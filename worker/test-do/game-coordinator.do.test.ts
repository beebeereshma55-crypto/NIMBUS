import { env, reset, runInDurableObject, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { signAdminToken } from '../src/auth/admin-auth';
import type { GameCoordinator } from '../src/durable-objects/game-coordinator';
import type { GameRoom } from '../src/durable-objects/game-room';

async function adminHeaders(adminId = 'admin_01'): Promise<HeadersInit> {
  const secret = (env as unknown as { ADMIN_AUTH_SECRET: string }).ADMIN_AUTH_SECRET;
  const token = await signAdminToken({
    adminId,
    secret,
    expiresAtMs: Date.now() + 60_000,
  });
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

function makeMatchBody(requestId: string, title = 'Phase 3 Coordinator Test') {
  return {
    requestId,
    title,
    gameType: 'LIVE_QUIZ',
    mode: 'COMPETITION',
    resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
    questions: [
      {
        questionId: 'q_0001',
        orderIndex: 0,
        prompt: 'What is the capital of AP?',
        options: [
          { optionId: 'a', label: 'Amaravati' },
          { optionId: 'b', label: 'Ongole' },
        ],
        correctOptionId: 'a',
        explanation: 'Amaravati is the capital.',
        timeLimitSec: 60,
        basePoints: 500,
      },
    ],
  };
}

describe('GameCoordinator Durable Object (Miniflare SQLite)', () => {
  beforeEach(async () => {
    await reset();
  });

  it('creates a match idempotently and rejects requestId reuse with a different payload', async () => {
    const headers = await adminHeaders();
    const body = makeMatchBody('req_create_01', 'First Match');

    const res1 = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    expect(res1.status).toBe(201);
    const json1 = (await res1.json()) as {
      match: { matchId: string; status: string };
      idempotentReplay: boolean;
    };
    expect(json1.idempotentReplay).toBe(false);
    expect(json1.match.status).toBe('CREATED');

    // Identical replay returns original match
    const res2 = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    expect(res2.status).toBe(200);
    const json2 = (await res2.json()) as {
      match: { matchId: string };
      idempotentReplay: boolean;
    };
    expect(json2.idempotentReplay).toBe(true);
    expect(json2.match.matchId).toBe(json1.match.matchId);

    // Same requestId with different payload -> 409 IDEMPOTENCY_KEY_CONFLICT
    const resConflict = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify(makeMatchBody('req_create_01', 'Mutated Title')),
    });
    expect(resConflict.status).toBe(409);
  });

  it('enforces single active match globally and rejects concurrent creation races', async () => {
    const headers = await adminHeaders();

    // Concurrent creation race with two distinct requestIds
    const [rA, rB] = await Promise.all([
      SELF.fetch('http://localhost/api/matches', {
        method: 'POST',
        headers,
        body: JSON.stringify(makeMatchBody('req_race_A', 'Race A')),
      }),
      SELF.fetch('http://localhost/api/matches', {
        method: 'POST',
        headers,
        body: JSON.stringify(makeMatchBody('req_race_B', 'Race B')),
      }),
    ]);

    const statuses = [rA.status, rB.status].sort();
    expect(statuses).toEqual([201, 409]);

    const winnerJson = (await (rA.status === 201 ? rA : rB).json()) as {
      match: { matchId: string };
    };
    const loserJson = (await (rA.status === 409 ? rA : rB).json()) as {
      error: { code: string };
    };
    expect(loserJson.error.code).toBe('ACTIVE_MATCH_EXISTS');

    // End/cancel the active match, then verify a new match can be created
    const cancelRes = await SELF.fetch(
      `http://localhost/api/matches/${winnerJson.match.matchId}/commands`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          commandId: 'cmd_cancel_1',
          command: 'CANCEL_MATCH',
        }),
      },
    );
    expect(cancelRes.status).toBe(200);

    const nextRes = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify(makeMatchBody('req_after_cancel', 'Second Match')),
    });
    expect(nextRes.status).toBe(201);
  });

  it('rejects unauthorized admin requests across coordinator and room endpoints', async () => {
    const unauthCreate = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeMatchBody('req_unauth_01')),
    });
    expect(unauthCreate.status).toBe(401);

    const headers = await adminHeaders();
    const created = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify(makeMatchBody('req_auth_ok')),
    });
    expect(created.status).toBe(201);
    const { match } = (await created.json()) as { match: { matchId: string } };

    // Bad token rejected on host command and host-session
    const badCmd = await SELF.fetch(`http://localhost/api/matches/${match.matchId}/commands`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer invalid.token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ commandId: 'cmd_1', command: 'OPEN_LOBBY' }),
    });
    expect(badCmd.status).toBe(401);

    const badHost = await SELF.fetch(
      `http://localhost/api/matches/${match.matchId}/host-session`,
      { method: 'POST' },
    );
    expect(badHost.status).toBe(401);
  });

  it('recovers global active-match lock after missed terminal sync or orphaned reservation', async () => {
    const headers = await adminHeaders();
    const res1 = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify(makeMatchBody('req_stuck_1', 'Stuck Match')),
    });
    expect(res1.status).toBe(201);
    const { match } = (await res1.json()) as { match: { matchId: string } };

    // End match directly on GameRoom and simulate failed coordinator sync (registry still says CREATED)
    const roomStub = (
      env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }
    ).GAME_ROOM.getByName(match.matchId);
    await roomStub.executeHostCommand({
      adminId: 'admin_01',
      command: { commandId: 'cmd_direct_cancel', command: 'CANCEL_MATCH' },
    });

    const coordStub = (
      env as unknown as { GAME_COORDINATOR: DurableObjectNamespace<GameCoordinator> }
    ).GAME_COORDINATOR.getByName('global');
    await runInDurableObject(coordStub, async (_inst, state) => {
      state.storage.sql.exec(
        "UPDATE matches_registry SET status = 'IN_PROGRESS', ended_at_ms = NULL WHERE match_id = ?",
        match.matchId,
      );
    });

    // Creating a new match triggers reconcileActiveMatch(), heals stale registry, and succeeds
    const res2 = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify(makeMatchBody('req_recovered_2', 'Recovered Match')),
    });
    expect(res2.status).toBe(201);

    // Simulate an orphaned CREATED reservation (>10s old) with uninitialized GameRoom
    await runInDurableObject(coordStub, async (_inst, state) => {
      state.storage.sql.exec("UPDATE matches_registry SET status = 'CANCELLED'");
      state.storage.sql.exec(
        `INSERT INTO matches_registry
          (match_id, title, status, created_by_admin_id, created_at_ms, updated_at_ms)
         VALUES ('m_orphan_9999', 'Orphan', 'CREATED', 'admin_01', ?, ?)`,
        Date.now() - 20_000,
        Date.now() - 20_000,
      );
    });

    const active = await SELF.fetch('http://localhost/api/matches/active', { headers });
    expect(active.status).toBe(200);
    const activeJson = (await active.json()) as { activeMatch: unknown };
    expect(activeJson.activeMatch).toBeNull();
  });

  it('enforces strict ALLOWED_ORIGINS CORS on OPTIONS preflight and HTTP responses', async () => {
    const okPreflight = await SELF.fetch('http://localhost/api/matches', {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:3000' },
    });
    expect(okPreflight.status).toBe(204);
    expect(okPreflight.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:3000');
    expect(okPreflight.headers.get('Vary')).toContain('Origin');

    const badPreflight = await SELF.fetch('http://localhost/api/matches', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    expect(badPreflight.status).toBe(403);
    expect(badPreflight.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const healthOk = await SELF.fetch('http://localhost/health', {
      headers: { Origin: 'http://localhost:3000' },
    });
    expect(healthOk.status).toBe(200);
    expect(healthOk.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:3000');

    const healthBad = await SELF.fetch('http://localhost/health', {
      headers: { Origin: 'https://evil.example' },
    });
    expect(healthBad.status).toBe(200);
    expect(healthBad.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('exposes allowAnswerChange on GET /api/matches/:matchId/public-status for Custom Mode Live Quiz', async () => {
    const headers = await adminHeaders();
    const customBody = {
      ...makeMatchBody('req_custom_allow_change', 'Custom Answer Change'),
      mode: 'CUSTOM',
      config: {
        customConfig: {
          allowAnswerChange: true,
        },
      },
    };
    const created = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify(customBody),
    });
    expect(created.status).toBe(201);
    const { match } = (await created.json()) as { match: { matchId: string } };

    const statusRes = await SELF.fetch(`http://localhost/api/matches/${match.matchId}/public-status`);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { allowAnswerChange?: boolean };
    expect(statusJson.allowAnswerChange).toBe(true);
  });
});
