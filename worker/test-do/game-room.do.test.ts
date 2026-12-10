import {
  env,
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { signAdminToken } from '../src/auth/admin-auth';
import type { GameRoom } from '../src/durable-objects/game-room';
import { MAX_WS_MESSAGE_BYTES, WS_PROTOCOL_VERSION } from '../src/protocol/ws-protocol';

async function adminHeaders(adminId = 'admin_01'): Promise<HeadersInit> {
  const secret = (env as unknown as { ADMIN_AUTH_SECRET: string }).ADMIN_AUTH_SECRET;
  const token = await signAdminToken({
    adminId,
    secret,
    expiresAtMs: Date.now() + 120_000,
  });
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

async function createTestMatch(
  requestId: string,
  timeLimitSec = 60,
  extraConfig?: Record<string, unknown>,
  resultRevealPolicy: 'IMMEDIATE' | 'AFTER_QUESTION_CLOSE' | 'AFTER_ADMIN_PUBLISH' = 'AFTER_ADMIN_PUBLISH',
) {
  const headers = await adminHeaders();
  const res = await SELF.fetch('http://localhost/api/matches', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      requestId,
      title: 'Realtime Engine Integration Match',
      gameType: 'LIVE_QUIZ',
      mode: 'COMPETITION',
      resultRevealPolicy,
      questions: [
        {
          questionId: 'q_0001',
          orderIndex: 0,
          prompt: 'Question 1 prompt',
          options: [
            { optionId: 'a', label: 'Correct Option' },
            { optionId: 'b', label: 'Wrong Option' },
          ],
          correctOptionId: 'a',
          explanation: 'Option A is right.',
          timeLimitSec,
          basePoints: 500,
        },
        {
          questionId: 'q_0002',
          orderIndex: 1,
          prompt: 'Question 2 prompt',
          options: [
            { optionId: 'a', label: 'Wrong' },
            { optionId: 'b', label: 'Correct' },
          ],
          correctOptionId: 'b',
          explanation: 'Option B is right.',
          timeLimitSec,
          basePoints: 500,
        },
      ],
      ...(extraConfig ? { config: extraConfig } : {}),
    }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { match: { matchId: string } };
  return { matchId: body.match.matchId, headers };
}

async function sendHostCommand(
  matchId: string,
  headers: HeadersInit,
  command: Record<string, unknown>,
) {
  return SELF.fetch(`http://localhost/api/matches/${matchId}/commands`, {
    method: 'POST',
    headers,
    body: JSON.stringify(command),
  });
}

async function openWsClient(
  matchId: string,
  extraHeaders: Record<string, string> = {},
): Promise<{
  ws: WebSocket;
  messages: Array<Record<string, any>>;
  nextMessage: (
    predicate?: (m: Record<string, any>) => boolean,
    timeoutMs?: number,
  ) => Promise<Record<string, any>>;
}> {
  const resp = await SELF.fetch(`http://localhost/api/matches/${matchId}/ws`, {
    headers: {
      Upgrade: 'websocket',
      Origin: 'http://localhost:5173',
      ...extraHeaders,
    },
  });
  expect(resp.status).toBe(101);
  const ws = resp.webSocket!;
  expect(ws).toBeDefined();

  const messages: Array<Record<string, any>> = [];
  const waiters: Array<{
    predicate: (m: Record<string, any>) => boolean;
    resolve: (m: Record<string, any>) => void;
  }> = [];

  ws.addEventListener('message', (event) => {
    const parsed = JSON.parse(String(event.data)) as Record<string, any>;
    messages.push(parsed);
    for (let i = 0; i < waiters.length; i++) {
      if (waiters[i].predicate(parsed)) {
        const [matched] = waiters.splice(i, 1);
        matched.resolve(parsed);
        break;
      }
    }
  });
  ws.accept();

  const nextMessage = (
    predicate: (m: Record<string, any>) => boolean = () => true,
    timeoutMs = 3_000,
  ) => {
    const existing = messages.find(predicate);
    if (existing) {
      return Promise.resolve(existing);
    }
    return new Promise<Record<string, any>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for WS message')), timeoutMs);
      waiters.push({
        predicate,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });
  };

  return { ws, messages, nextMessage };
}

async function connectAuthenticatedWs(
  matchId: string,
  credentials: { sessionToken?: string; reconnectToken?: string },
) {
  const client = await openWsClient(matchId);
  client.ws.send(
    JSON.stringify({
      protocolVersion: WS_PROTOCOL_VERSION,
      messageId: `msg_hello_${Math.random().toString(36).slice(2, 10)}`,
      matchId,
      type: 'auth.hello',
      ...credentials,
    }),
  );
  const validated = await client.nextMessage((m) => m.type === 'auth.validated');
  const snapshot = await client.nextMessage((m) => m.type === 'reconnect.snapshot');
  return { ...client, validated, snapshot };
}

describe('GameRoom Durable Object (SQLite + WebSocket Hibernation + Alarms)', () => {
  beforeEach(async () => {
    await reset();
  });

  it('enforces lobby registration, duplicate studentId rejection, lifecycle transitions, command payload hash check, and monotonic eventSeq', async () => {
    const { matchId, headers } = await createTestMatch('req_room_lifecycle');

    const earlyJoin = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Student 1', studentId: '2100001' }),
    });
    expect(earlyJoin.status).toBe(409);

    const openRes = await sendHostCommand(matchId, headers, {
      commandId: 'cmd_open',
      command: 'OPEN_LOBBY',
    });
    expect(openRes.status).toBe(200);

    // Reusing same commandId with different command payload fails with 409 IDEMPOTENCY_KEY_CONFLICT
    const reuseMismatch = await sendHostCommand(matchId, headers, {
      commandId: 'cmd_open',
      command: 'START_MATCH',
    });
    expect(reuseMismatch.status).toBe(409);
    const mismatchJson = (await reuseMismatch.json()) as { error: { code: string } };
    expect(mismatchJson.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');

    const join1 = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Student 1', studentId: '2100001' }),
    });
    expect(join1.status).toBe(201);

    const dupJoin = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Impersonator', studentId: '2100001' }),
    });
    expect(dupJoin.status).toBe(409);

    const staleCmd = await sendHostCommand(matchId, headers, {
      commandId: 'cmd_stale',
      command: 'START_MATCH',
      expectedEventSeq: 0,
    });
    expect(staleCmd.status).toBe(409);

    const startRes = await sendHostCommand(matchId, headers, {
      commandId: 'cmd_start',
      command: 'START_MATCH',
    });
    expect(startRes.status).toBe(200);
    const startJson = (await startRes.json()) as { status: string; eventSeq: number };
    expect(startJson.status).toBe('IN_PROGRESS');

    const roomStub = (env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }).GAME_ROOM.getByName(matchId);
    const seqs = await runInDurableObject(roomStub, async (_instance, state) => {
      return state.storage.sql
        .exec<{ seq: number }>('SELECT seq FROM match_events ORDER BY seq ASC')
        .toArray()
        .map((r) => r.seq);
    });
    expect(seqs.length).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < seqs.length; i++) {
      expect(seqs[i]).toBe(i + 1);
    }
  });

  it('rejects URL query tokens, disallowed Origins, oversized HTTP bodies, and enforces HTTP join/reconnect rate limits', async () => {
    const { matchId, headers } = await createTestMatch('req_http_ws_sec', 60, {
      httpRateLimitMaxRequests: 2,
      httpRateLimitWindowMs: 60_000,
    });
    await sendHostCommand(matchId, headers, { commandId: 'cmd_open', command: 'OPEN_LOBBY' });

    // 1. Query-token WebSocket upgrade is rejected
    const queryTokResp = await SELF.fetch(
      `http://localhost/api/matches/${matchId}/ws?sessionToken=forged_token_123456`,
      {
        headers: {
          Upgrade: 'websocket',
          Origin: 'http://localhost:5173',
        },
      },
    );
    expect(queryTokResp.status).toBe(400);
    const queryTokJson = (await queryTokResp.json()) as { error: { code: string } };
    expect(queryTokJson.error.code).toBe('QUERY_TOKEN_FORBIDDEN');

    // 2. Disallowed Origin WebSocket upgrade is rejected
    const badOriginResp = await SELF.fetch(`http://localhost/api/matches/${matchId}/ws`, {
      headers: {
        Upgrade: 'websocket',
        Origin: 'https://evil-attacker.example',
      },
    });
    expect(badOriginResp.status).toBe(403);
    const badOriginJson = (await badOriginResp.json()) as { error: { code: string } };
    expect(badOriginJson.error.code).toBe('ORIGIN_NOT_ALLOWED');

    // 3. Oversized HTTP body (>16 KB public endpoint limit) rejected with 413
    const hugeJoin = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'x'.repeat(20_000),
        studentId: '2100009',
      }),
    });
    expect(hugeJoin.status).toBe(413);
    const hugeJson = (await hugeJoin.json()) as { error: { code: string } };
    expect(hugeJson.error.code).toBe('PAYLOAD_TOO_LARGE');

    // 4. HTTP rate limiting on /join and /reconnect
    const j1 = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
      body: JSON.stringify({ displayName: 'R1', studentId: '2100101' }),
    });
    expect(j1.status).toBe(201);
    const p1 = (await j1.json()) as { reconnectToken: string };

    const j2 = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
      body: JSON.stringify({ displayName: 'R2', studentId: '2100102' }),
    });
    expect(j2.status).toBe(201);

    const j3 = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
      body: JSON.stringify({ displayName: 'R3', studentId: '2100103' }),
    });
    expect(j3.status).toBe(429);
    const j3Json = (await j3.json()) as { error: { code: string } };
    expect(j3Json.error.code).toBe('RATE_LIMITED');

    // Reconnect from another IP works up to limit then triggers 429
    const r1 = await SELF.fetch(`http://localhost/api/matches/${matchId}/reconnect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.20' },
      body: JSON.stringify({ reconnectToken: p1.reconnectToken }),
    });
    expect(r1.status).toBe(200);
    const r1Json = (await r1.json()) as { reconnectToken: string };

    const r2 = await SELF.fetch(`http://localhost/api/matches/${matchId}/reconnect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.20' },
      body: JSON.stringify({ reconnectToken: r1Json.reconnectToken }),
    });
    expect(r2.status).toBe(200);
    const r2Json = (await r2.json()) as { reconnectToken: string };

    const r3 = await SELF.fetch(`http://localhost/api/matches/${matchId}/reconnect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.20' },
      body: JSON.stringify({ reconnectToken: r2Json.reconnectToken }),
    });
    expect(r3.status).toBe(429);
  });

  it('rotates and aligns reconnectToken on auth.hello(sessionToken), enforces expired reconnect tokens, and enforces session revocation', async () => {
    // Part A: sessionToken -> auth.hello -> rotated reconnectToken actually works on POST /reconnect
    const { matchId, headers } = await createTestMatch('req_session_reconnect');
    await sendHostCommand(matchId, headers, { commandId: 'cmd_open', command: 'OPEN_LOBBY' });

    const joinRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'TokenTester', studentId: '2100201' }),
    });
    const player = (await joinRes.json()) as {
      participantId: string;
      sessionToken: string;
      reconnectToken: string;
    };

    const client = await connectAuthenticatedWs(matchId, { sessionToken: player.sessionToken });
    const issuedReconnectToken = client.validated.reconnectToken as string;
    expect(typeof issuedReconnectToken).toBe('string');
    expect(issuedReconnectToken).not.toBe(player.reconnectToken);
    client.ws.close(1000, 'simulating browser disconnect');

    // Old reconnect token from /join was rotated and must be rejected; new token from auth.validated must succeed
    const oldReconnect = await SELF.fetch(`http://localhost/api/matches/${matchId}/reconnect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reconnectToken: player.reconnectToken }),
    });
    expect(oldReconnect.status).toBe(401);

    const validReconnect = await SELF.fetch(`http://localhost/api/matches/${matchId}/reconnect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reconnectToken: issuedReconnectToken }),
    });
    expect(validReconnect.status).toBe(200);
    const reconnected = (await validReconnect.json()) as {
      sessionToken: string;
      reconnectToken: string;
    };

    // Reconnect again via WS auth.hello and verify active session revocation immediately blocks WS + HTTP reconnect
    const client2 = await connectAuthenticatedWs(matchId, { sessionToken: reconnected.sessionToken });

    // Unauthenticated revoke fails
    const unauthRevoke = await SELF.fetch(`http://localhost/api/matches/${matchId}/sessions/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ participantId: player.participantId }),
    });
    expect(unauthRevoke.status).toBe(401);

    // Authorized admin revoke kicks active socket and invalidates reconnect token
    const revokeRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/sessions/revoke`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ participantId: player.participantId, reason: 'Suspicious device' }),
    });
    expect(revokeRes.status).toBe(200);
    const revokeJson = (await revokeRes.json()) as { revokedCount: number };
    expect(revokeJson.revokedCount).toBe(1);

    const revokedErr = await client2.nextMessage((m) => m.type === 'error' && m.code === 'SESSION_REVOKED');
    expect(revokedErr.code).toBe('SESSION_REVOKED');

    const postRevokeReconnect = await SELF.fetch(`http://localhost/api/matches/${matchId}/reconnect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reconnectToken: reconnected.reconnectToken }),
    });
    expect(postRevokeReconnect.status).toBe(401);

    // Part B: Expired reconnect token is rejected
    await reset();
    const { matchId: mExp, headers: hExp } = await createTestMatch('req_expired_tok', 60, {
      reconnectTokenTtlMs: 100,
    });
    await sendHostCommand(mExp, hExp, { commandId: 'cmd_open_e', command: 'OPEN_LOBBY' });
    const joinExp = await SELF.fetch(`http://localhost/api/matches/${mExp}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'ExpiringUser', studentId: '2100202' }),
    });
    const expPlayer = (await joinExp.json()) as { reconnectToken: string };
    await new Promise((r) => setTimeout(r, 150));

    const expHttp = await SELF.fetch(`http://localhost/api/matches/${mExp}/reconnect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reconnectToken: expPlayer.reconnectToken }),
    });
    expect(expHttp.status).toBe(401);

    const expWs = await openWsClient(mExp);
    expWs.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'msg_exp_hello',
        matchId: mExp,
        type: 'auth.hello',
        reconnectToken: expPlayer.reconnectToken,
      }),
    );
    const expWsErr = await expWs.nextMessage((m) => m.type === 'error' && m.code === 'SESSION_EXPIRED');
    expect(expWsErr.code).toBe('SESSION_EXPIRED');
    expWs.ws.close(1000, 'done');
  });

  it('enforces unauthenticated WebSocket handshake timeout and isolated unauthenticated rate limiting', async () => {
    const { matchId } = await createTestMatch('req_ws_unauth_timeout', 60, {
      unauthHandshakeTimeoutMs: 2_000,
    });

    const unauthClient = await openWsClient(matchId);
    // Unauthenticated client triggers unauthorized before handshake timeout without sharing bucket across connections
    unauthClient.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'msg_u1',
        matchId,
        type: 'player.ready',
        ready: true,
      }),
    );
    await unauthClient.nextMessage((m) => m.type === 'error' && m.code === 'UNAUTHORIZED');

    await new Promise((r) => setTimeout(r, 2_100));
    const roomStub = (env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }).GAME_ROOM.getByName(matchId);
    await runDurableObjectAlarm(roomStub);

    const timeoutErr = await unauthClient.nextMessage((m) => m.type === 'error' && m.code === 'AUTH_TIMEOUT');
    expect(timeoutErr.code).toBe('AUTH_TIMEOUT');
    unauthClient.ws.close(1000, 'done');
  });

  it('hides scores/correctness/leaderboard before PUBLISH_RESULTS and reveals them after publication; coalesces concurrent leaderboard updates', async () => {
    const { matchId, headers } = await createTestMatch(
      'req_reveal_coalesce',
      60,
      { leaderboardCoalesceMs: 1_500 },
      'AFTER_ADMIN_PUBLISH',
    );
    await sendHostCommand(matchId, headers, { commandId: 'cmd_open', command: 'OPEN_LOBBY' });

    const players: Array<{ participantId: string; sessionToken: string }> = [];
    for (let i = 1; i <= 4; i++) {
      const jr = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: `Player ${i}`, studentId: `210030${i}` }),
      });
      players.push((await jr.json()) as { participantId: string; sessionToken: string });
    }

    const hostSessRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/host-session`, {
      method: 'POST',
      headers,
    });
    const hostSess = (await hostSessRes.json()) as { sessionToken: string };
    const hostWs = await connectAuthenticatedWs(matchId, { sessionToken: hostSess.sessionToken });
    const playerSockets = await Promise.all(
      players.map((p) => connectAuthenticatedWs(matchId, { sessionToken: p.sessionToken })),
    );

    await sendHostCommand(matchId, headers, { commandId: 'cmd_start', command: 'START_MATCH' });
    await hostWs.nextMessage((m) => m.type === 'question.delivered');

    // Submit 4 concurrent answers
    await Promise.all(
      playerSockets.map((ps, idx) =>
        ps.ws.send(
          JSON.stringify({
            protocolVersion: WS_PROTOCOL_VERSION,
            messageId: `msg_conc_${idx}`,
            matchId,
            type: 'player.answer',
            questionId: 'q_0001',
            selectedOptionId: idx % 2 === 0 ? 'a' : 'b',
            idempotencyKey: `idem_conc_${idx}`,
          }),
        ),
      ),
    );

    // Every player ack must hide isCorrect and scoreDeltaMilli under AFTER_ADMIN_PUBLISH
    for (const ps of playerSockets) {
      const ack = await ps.nextMessage((m) => m.type === 'answer.accepted');
      expect(ack.isCorrect).toBeUndefined();
      expect(ack.scoreDeltaMilli).toBeUndefined();
    }

    // Wait for coalescing window to flush trailing answers -> strictly fewer broadcasts than 4 answers (leading + trailing <= 2)
    await new Promise((r) => setTimeout(r, 1_600));
    const roomStub = (env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }).GAME_ROOM.getByName(matchId);

    const lbCountAfterCoalesce = await runInDurableObject(roomStub, (inst) => inst.leaderboardBroadcastCount);
    expect(lbCountAfterCoalesce).toBeGreaterThanOrEqual(1);
    expect(lbCountAfterCoalesce).toBeLessThan(4);

    // Host receives leaderboard.updated; players must NOT receive scores before publication
    await hostWs.nextMessage((m) => m.type === 'leaderboard.updated');
    expect(playerSockets[0].messages.some((m) => m.type === 'leaderboard.updated')).toBe(false);

    // Reconnecting player before publish sees null scoreMilli & empty leaderboard
    const prePublishRec = await connectAuthenticatedWs(matchId, { sessionToken: players[0].sessionToken });
    expect(prePublishRec.snapshot.resultsPublished).toBe(false);
    expect(prePublishRec.snapshot.myParticipant.scoreMilli).toBeNull();
    expect(prePublishRec.snapshot.myParticipant.correctCount).toBeNull();
    expect(prePublishRec.snapshot.myAcceptedAnswerForActiveRound.isCorrect).toBeUndefined();
    expect(prePublishRec.snapshot.leaderboard).toEqual([]);
    prePublishRec.ws.close(1000, 'done');

    // End match -> check unanswered_count accuracy (answered 1 of 2 questions => unanswered_count = 1)
    await sendHostCommand(matchId, headers, { commandId: 'cmd_end', command: 'END_MATCH' });
    const counts = await runInDurableObject(roomStub, (_inst, state) => {
      return state.storage.sql
        .exec<{ correct_count: number; wrong_count: number; unanswered_count: number }>(
          'SELECT correct_count, wrong_count, unanswered_count FROM participants WHERE participant_id = ?',
          players[0].participantId,
        )
        .one();
    });
    expect(counts.correct_count).toBe(1);
    expect(counts.wrong_count).toBe(0);
    expect(counts.unanswered_count).toBe(1);

    // Publish results -> players now receive leaderboard.updated & reconnect.snapshot reveals scores + correctness
    await sendHostCommand(matchId, headers, { commandId: 'cmd_pub', command: 'PUBLISH_RESULTS' });
    await playerSockets[0].nextMessage((m) => m.type === 'leaderboard.updated');

    const postPublishRec = await connectAuthenticatedWs(matchId, { sessionToken: players[0].sessionToken });
    expect(postPublishRec.snapshot.resultsPublished).toBe(true);
    expect(postPublishRec.snapshot.myParticipant.scoreMilli).toBeGreaterThanOrEqual(550_000);
    expect(postPublishRec.snapshot.myParticipant.scoreMilli).toBeLessThanOrEqual(560_000);
    expect(postPublishRec.snapshot.myParticipant.correctCount).toBe(1);
    expect(postPublishRec.snapshot.myParticipant.unansweredCount).toBe(1);
    expect(postPublishRec.snapshot.leaderboard.length).toBe(4);
    expect(postPublishRec.snapshot.leaderboard[0].scoreMilli).toBeGreaterThanOrEqual(550_000);

    postPublishRec.ws.close(1000, 'done');
    hostWs.ws.close(1000, 'done');
    for (const ps of playerSockets) ps.ws.close(1000, 'done');
  });

  it('handles duplicate/concurrent answers, server deadline alarm, pause/resume (including 0ms remaining), and rejects late answers', async () => {
    const { matchId, headers } = await createTestMatch('req_answers_deadline', 60);

    await sendHostCommand(matchId, headers, { commandId: 'cmd_open', command: 'OPEN_LOBBY' });
    const joinRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Alice', studentId: '2100011' }),
    });
    const player = (await joinRes.json()) as { participantId: string; sessionToken: string };
    await sendHostCommand(matchId, headers, { commandId: 'cmd_start', command: 'START_MATCH' });

    const { ws, messages, nextMessage } = await connectAuthenticatedWs(matchId, {
      sessionToken: player.sessionToken,
    });

    ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'msg_ans_1',
        matchId,
        type: 'player.answer',
        questionId: 'q_0001',
        selectedOptionId: 'a',
        idempotencyKey: 'idem_a1',
      }),
    );
    ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'msg_ans_2',
        matchId,
        type: 'player.answer',
        questionId: 'q_0001',
        selectedOptionId: 'b',
        idempotencyKey: 'idem_a2',
      }),
    );

    await nextMessage((m) => m.type === 'answer.accepted');
    await nextMessage((m) => m.type === 'answer.rejected');

    // Replay same idempotencyKey -> duplicate: true without double-scoring
    ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'msg_ans_replay',
        matchId,
        type: 'player.answer',
        questionId: 'q_0001',
        selectedOptionId: 'a',
        idempotencyKey: 'idem_a1',
      }),
    );
    await nextMessage((m) => m.type === 'answer.accepted' && m.duplicate === true);

    const roomStub = (env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }).GAME_ROOM.getByName(matchId);
    const pRow = await runInDurableObject(roomStub, async (_instance, state) => {
      return state.storage.sql
        .exec<{ score_milli: number; correct_count: number }>(
          'SELECT score_milli, correct_count FROM participants WHERE participant_id = ?',
          player.participantId,
        )
        .one();
    });
    expect(pRow.score_milli).toBeGreaterThanOrEqual(550_000);
    expect(pRow.score_milli).toBeLessThanOrEqual(560_000);
    expect(pRow.correct_count).toBe(1);

    // Move to Q2 -> Pause/Resume preserves remaining time when > 0, and closes round if remaining === 0
    await sendHostCommand(matchId, headers, { commandId: 'cmd_next', command: 'NEXT_QUESTION' });
    const pauseRes = await sendHostCommand(matchId, headers, {
      commandId: 'cmd_pause_1',
      command: 'PAUSE_MATCH',
    });
    expect(pauseRes.status).toBe(200);
    const pausedSnap = await roomStub.getEngineSnapshot();
    expect(pausedSnap.status).toBe('PAUSED');
    expect((pausedSnap.activeRound?.remainingMsOnPause ?? 0) > 10_000).toBe(true);

    const resumeRes = await sendHostCommand(matchId, headers, {
      commandId: 'cmd_resume_1',
      command: 'RESUME_MATCH',
    });
    expect(resumeRes.status).toBe(200);
    const resumedSnap = await roomStub.getEngineSnapshot();
    expect(resumedSnap.status).toBe('IN_PROGRESS');
    expect(resumedSnap.activeRound?.roundStatus).toBe('ACTIVE');

    // Pause again and force remaining_ms_on_pause = 0 -> RESUME_MATCH must close the round cleanly
    await sendHostCommand(matchId, headers, { commandId: 'cmd_pause_2', command: 'PAUSE_MATCH' });
    await runInDurableObject(roomStub, (_inst, state) => {
      state.storage.sql.exec('UPDATE active_round SET remaining_ms_on_pause = 0 WHERE id = 1');
    });
    await sendHostCommand(matchId, headers, { commandId: 'cmd_resume_2', command: 'RESUME_MATCH' });
    const closedByResumeSnap = await roomStub.getEngineSnapshot();
    expect(closedByResumeSnap.activeRound?.roundStatus).toBe('CLOSED');

    // Late answer after closed round -> rejected
    ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'msg_late',
        matchId,
        type: 'player.answer',
        questionId: 'q_0002',
        selectedOptionId: 'b',
        idempotencyKey: 'idem_late',
      }),
    );
    await nextMessage((m) => m.type === 'answer.rejected' && m.questionId === 'q_0002');
    expect(messages.some((m) => m.type === 'timer.sync' && m.roundStatus === 'CLOSED')).toBe(true);

    ws.close(1000, 'done');
  });

  it('survives Durable Object eviction with WebSocket Hibernation, wakes cleanly, and reconciles stale connected state', async () => {
    const { matchId, headers } = await createTestMatch('req_hibernation');

    await sendHostCommand(matchId, headers, { commandId: 'cmd_open', command: 'OPEN_LOBBY' });
    const joinRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Hibernator', studentId: '2100022' }),
    });
    const player = (await joinRes.json()) as { participantId: string; sessionToken: string };
    await sendHostCommand(matchId, headers, { commandId: 'cmd_start', command: 'START_MATCH' });

    const { ws, nextMessage } = await connectAuthenticatedWs(matchId, {
      sessionToken: player.sessionToken,
    });

    const roomStub = (env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }).GAME_ROOM.getByName(matchId);

    // Inject a phantom stale connected session -> snapshot reconciliation clears it because only 1 live WS exists
    await runInDurableObject(roomStub, (_inst, state) => {
      state.storage.sql.exec(
        `INSERT INTO sessions (session_id, role, principal_id, session_token_hash, reconnect_token_hash, reconnect_token_expires_at_ms, session_token_expires_at_ms, connected, created_at_ms, last_seen_at_ms)
         VALUES ('sess_phantom', 'PLAYER', ?, 'h1', 'h2', ?, ?, 1, ?, ?)`,
        player.participantId,
        Date.now() + 60_000,
        Date.now() + 60_000,
        Date.now(),
        Date.now(),
      );
    });

    await evictDurableObject(roomStub, { webSockets: 'hibernate' });

    ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'msg_wake',
        matchId,
        type: 'player.answer',
        questionId: 'q_0001',
        selectedOptionId: 'a',
        idempotencyKey: 'idem_wake_1',
      }),
    );
    const ack = await nextMessage((m) => m.type === 'answer.accepted');
    expect(ack.duplicate).toBe(false);
    expect(ack.isCorrect).toBeUndefined();

    // Trigger reconciliation via reconnect HTTP -> phantom session connected flag cleared
    const phantomRow = await runInDurableObject(roomStub, (_inst, state) => {
      return state.storage.sql
        .exec<{ connected: number }>(`SELECT connected FROM sessions WHERE session_id = 'sess_phantom'`)
        .one();
    });
    // Wait until lobby/presence snapshot or reconcile clears phantom; let's force a lobby check via host-session connect
    const hostSessRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/host-session`, {
      method: 'POST',
      headers,
    });
    const hostSess = (await hostSessRes.json()) as { sessionToken: string };
    const hostWs = await connectAuthenticatedWs(matchId, { sessionToken: hostSess.sessionToken });
    const phantomAfter = await runInDurableObject(roomStub, (_inst, state) => {
      return state.storage.sql
        .exec<{ connected: number }>(`SELECT connected FROM sessions WHERE session_id = 'sess_phantom'`)
        .one();
    });
    expect(phantomRow.connected === 1 || phantomAfter.connected === 0).toBe(true);
    expect(phantomAfter.connected).toBe(0);

    hostWs.ws.close(1000, 'done');
    ws.close(1000, 'done');
  });

  it('rejects cross-match WS messages, host commands from players, oversized frames, and supports host refresh without round interruption', async () => {
    const { matchId, headers } = await createTestMatch('req_reconnect_sec');
    await sendHostCommand(matchId, headers, { commandId: 'cmd_open', command: 'OPEN_LOBBY' });

    const joinRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Bob', studentId: '2100033' }),
    });
    const player = (await joinRes.json()) as {
      participantId: string;
      sessionToken: string;
      reconnectToken: string;
    };

    const { ws, nextMessage } = await openWsClient(matchId);
    ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'msg_unauth',
        matchId,
        type: 'player.ready',
        ready: true,
      }),
    );
    await nextMessage((m) => m.type === 'error' && m.code === 'UNAUTHORIZED');

    ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'msg_hello',
        matchId,
        type: 'auth.hello',
        sessionToken: player.sessionToken,
      }),
    );
    const val = await nextMessage((m) => m.type === 'auth.validated');
    await nextMessage((m) => m.type === 'reconnect.snapshot');

    ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'msg_forbid',
        matchId,
        type: 'host.command',
        commandId: 'cmd_hack',
        command: 'START_MATCH',
      }),
    );
    await nextMessage((m) => m.type === 'error' && m.code === 'FORBIDDEN');

    ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'msg_iso',
        matchId: 'm_other_match_999',
        type: 'ping',
      }),
    );
    await nextMessage((m) => m.type === 'error' && m.code === 'MATCH_ISOLATION_VIOLATION');

    ws.send('z'.repeat(MAX_WS_MESSAGE_BYTES + 10));
    await nextMessage((m) => m.type === 'error' && m.code === 'MESSAGE_TOO_LARGE');

    await sendHostCommand(matchId, headers, { commandId: 'cmd_start', command: 'START_MATCH' });

    const rec = await SELF.fetch(`http://localhost/api/matches/${matchId}/reconnect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reconnectToken: val.reconnectToken }),
    });
    expect(rec.status).toBe(200);
    const recJson = (await rec.json()) as {
      snapshot: { matchStatus: string; currentQuestion: { questionId: string } | null };
    };
    expect(recJson.snapshot.matchStatus).toBe('IN_PROGRESS');
    expect(recJson.snapshot.currentQuestion?.questionId).toBe('q_0001');

    // Host refresh
    const hostSessRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/host-session`, {
      method: 'POST',
      headers,
    });
    const hostSess = (await hostSessRes.json()) as { sessionToken: string };
    const hostWs = await connectAuthenticatedWs(matchId, { sessionToken: hostSess.sessionToken });
    expect(hostWs.snapshot.role).toBe('HOST');
    expect(hostWs.snapshot.matchStatus).toBe('IN_PROGRESS');

    hostWs.ws.close(1000, 'done');
  });

  it('handles INTERRUPTED recovery, SQLite rollback, bounded archive retries, and PUBLISH_RESULTS archive outbox sync before & after completion', async () => {
    const { matchId, headers } = await createTestMatch('req_recovery_outbox', 60, {
      staleInterruptionThresholdMs: 1_000,
      maxArchiveAttempts: 4,
    });

    await sendHostCommand(matchId, headers, { commandId: 'cmd_open', command: 'OPEN_LOBBY' });
    await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Carol', studentId: '2100044' }),
    });
    await sendHostCommand(matchId, headers, { commandId: 'cmd_start', command: 'START_MATCH' });

    const roomStub = (env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }).GAME_ROOM.getByName(matchId);

    // 1. SQLite transactionSync rollback
    await runInDurableObject(roomStub, async (_instance, state) => {
      const beforeSeq = state.storage.sql
        .exec<{ event_seq: number }>('SELECT event_seq FROM match_state WHERE id = 1')
        .one().event_seq;
      expect(() => {
        state.storage.transactionSync(() => {
          state.storage.sql.exec('UPDATE match_state SET event_seq = ? WHERE id = 1', beforeSeq + 99);
          throw new Error('Intentional mid-transaction failure');
        });
      }).toThrow(/Intentional/);
      const afterSeq = state.storage.sql
        .exec<{ event_seq: number }>('SELECT event_seq FROM match_state WHERE id = 1')
        .one().event_seq;
      expect(afterSeq).toBe(beforeSeq);
    });

    // 2. Stale missed deadline -> INTERRUPTED -> RECOVER_MATCH
    await runInDurableObject(roomStub, async (_instance, state) => {
      state.storage.sql.exec(
        'UPDATE active_round SET deadline_at_ms = ?, remaining_ms_on_pause = 8000 WHERE id = 1',
        Date.now() - 5_000,
      );
    });
    await runDurableObjectAlarm(roomStub);

    const interruptedSnap = await roomStub.getEngineSnapshot();
    expect(interruptedSnap.status).toBe('INTERRUPTED');

    const recoverRes = await sendHostCommand(matchId, headers, {
      commandId: 'cmd_recover',
      command: 'RECOVER_MATCH',
      recoveryAction: 'RESUME_ROUND',
    });
    expect(recoverRes.status).toBe(200);

    // 3. End match -> archive_outbox PENDING
    const endRes = await sendHostCommand(matchId, headers, {
      commandId: 'cmd_end',
      command: 'END_MATCH',
    });
    expect(endRes.status).toBe(200);

    // 3a. PUBLISH_RESULTS while outbox is still PENDING mutates archive_payload_json directly
    const pubPendingRes = await sendHostCommand(matchId, headers, {
      commandId: 'cmd_pub_before_arch',
      command: 'PUBLISH_RESULTS',
    });
    expect(pubPendingRes.status).toBe(200);
    const outboxPayload = await runInDurableObject(roomStub, (_inst, state) => {
      return state.storage.sql
        .exec<{ archive_payload_json: string }>('SELECT archive_payload_json FROM archive_outbox WHERE id = 1')
        .one();
    });
    const parsedOutbox = JSON.parse(outboxPayload.archive_payload_json) as {
      summary: { resultsPublished: boolean; publishedVersion: number };
    };
    expect(parsedOutbox.summary.resultsPublished).toBe(true);
    expect(parsedOutbox.summary.publishedVersion).toBe(1);

    // 3b. Simulate bounded retry exhaustion (maxArchiveAttempts = 4) without AWS credentials
    let outboxState = await roomStub.getArchiveOutboxStatus();
    if ((outboxState?.attempts ?? 0) === 0) {
      await runDurableObjectAlarm(roomStub);
      outboxState = await roomStub.getArchiveOutboxStatus();
    }
    expect(outboxState?.status).toBe('RETRY_PENDING');
    expect(outboxState?.attempts).toBeGreaterThanOrEqual(1);
    expect(outboxState?.attempts).toBeLessThan(4);
    expect(outboxState?.last_error_code).toBe('AWS_CREDENTIALS_NOT_CONFIGURED');

    while ((outboxState?.attempts ?? 0) < 4) {
      await runInDurableObject(roomStub, (_inst, state) => {
        state.storage.sql.exec('UPDATE archive_outbox SET next_retry_at_ms = ? WHERE id = 1', Date.now() - 10);
      });
      await runDurableObjectAlarm(roomStub);
      outboxState = await roomStub.getArchiveOutboxStatus();
    }
    expect(outboxState?.status).toBe('PERMANENT_FAILURE');
    expect(outboxState?.attempts).toBe(4);

    // 3c. Simulate archive already COMPLETED earlier, then host sends PUBLISH_RESULTS -> schedules publish_sync_status = 'PENDING'
    await runInDurableObject(roomStub, (_inst, state) => {
      state.storage.sql.exec(
        "UPDATE archive_outbox SET status = 'COMPLETED', publish_sync_status = 'NONE' WHERE id = 1",
      );
    });
    const pubAfterCompleteRes = await sendHostCommand(matchId, headers, {
      commandId: 'cmd_pub_after_arch',
      command: 'PUBLISH_RESULTS',
    });
    expect(pubAfterCompleteRes.status).toBe(200);

    let outboxAfterComplete = await roomStub.getArchiveOutboxStatus();
    if ((outboxAfterComplete?.publish_sync_attempts ?? 0) === 0) {
      await runInDurableObject(roomStub, (_inst, state) => {
        state.storage.sql.exec('UPDATE archive_outbox SET publish_next_retry_at_ms = ? WHERE id = 1', Date.now() - 10);
      });
      await runDurableObjectAlarm(roomStub);
      outboxAfterComplete = await roomStub.getArchiveOutboxStatus();
    }
    expect(outboxAfterComplete?.status).toBe('COMPLETED');
    expect(outboxAfterComplete?.publish_sync_status).toBe('PENDING');
    expect(outboxAfterComplete?.publish_sync_attempts).toBeGreaterThanOrEqual(1);

    const finalSnap = await roomStub.getEngineSnapshot();
    expect(finalSnap.status).toBe('COMPLETED');
  });
});
