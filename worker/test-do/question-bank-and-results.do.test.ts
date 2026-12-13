import { env, reset, runInDurableObject, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { GameCoordinator } from '../src/durable-objects/game-coordinator';
import { WS_PROTOCOL_VERSION } from '../src/protocol/ws-protocol';
import { adminHeaders, getTestBootstrapPassword, loginAdminSession } from './test-admin-auth';

async function connectWsAuth(
  matchId: string,
  credentials: { sessionToken?: string; reconnectToken?: string },
) {
  const resp = await SELF.fetch(`http://localhost/api/matches/${matchId}/ws`, {
    headers: { Upgrade: 'websocket', Origin: 'http://localhost:5173' },
  });
  expect(resp.status).toBe(101);
  const ws = resp.webSocket!;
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

  const nextMessage = (predicate: (m: Record<string, any>) => boolean, timeoutMs = 10_000) => {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise<Record<string, any>>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(
              `Timed out waiting for WS message (seen: ${messages.map((m) => m.type).join(',')})`,
            ),
          ),
        timeoutMs,
      );
      waiters.push({
        predicate,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });
  };

  ws.send(
    JSON.stringify({
      protocolVersion: WS_PROTOCOL_VERSION,
      messageId: `msg_auth_${Math.random().toString(36).slice(2, 10)}`,
      matchId,
      type: 'auth.hello',
      ...credentials,
    }),
  );
  await nextMessage((m) => m.type === 'auth.validated');
  const snapshot = await nextMessage((m) => m.type === 'reconnect.snapshot');
  return { ws, messages, nextMessage, snapshot };
}

describe('QuestionBank DO, Exact-Match Questions, Scoring Profiles, Winners-Only & Results APIs', () => {
  beforeEach(async () => {
    await reset();
  });

  it('persists, lists, updates, validates, and deletes QuestionBank packs with auth enforcement', async () => {
    const unauth = await SELF.fetch('http://localhost/api/question-packs');
    expect(unauth.status).toBe(401);

    const headers = await adminHeaders();
    const createRes = await SELF.fetch('http://localhost/api/question-packs', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        packId: 'pack_systems_01',
        title: 'Distributed Systems Finals',
        topic: 'Systems',
        questions: [
          {
            questionId: 'q_sys_01',
            orderIndex: 0,
            questionType: 'MULTIPLE_CHOICE',
            topic: 'Networking',
            prompt: 'Which protocol powers Cloudflare Durable Object WebSockets?',
            options: [
              { optionId: 'a', label: 'WebSocket' },
              { optionId: 'b', label: 'FTP' },
            ],
            correctOptionId: 'a',
            explanation: 'Native WebSocket.',
            timeLimitSec: 60,
            basePoints: 500,
          },
          {
            questionId: 'q_sys_02',
            orderIndex: 1,
            questionType: 'EXACT_MATCH',
            topic: 'Storage',
            prompt: 'Name the database embedded inside each Durable Object.',
            options: [],
            correctOptionId: 'SQLite',
            acceptedAnswers: ['SQLite', 'DO SQLite'],
            explanation: 'Durable Objects embed SQLite.',
            timeLimitSec: 60,
            basePoints: 500,
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);

    const listRes = await SELF.fetch('http://localhost/api/question-packs', { headers });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { packs: Array<{ packId: string; questions: any[] }> };
    expect(listBody.packs).toHaveLength(1);
    expect(listBody.packs[0].packId).toBe('pack_systems_01');
    expect(listBody.packs[0].questions[1].questionType).toBe('EXACT_MATCH');

    const dupRes = await SELF.fetch('http://localhost/api/question-packs/pack_systems_02', {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        packId: 'pack_systems_02',
        title: 'Duplicate Check',
        topic: 'Systems',
        questions: [
          {
            questionId: 'dup_q',
            orderIndex: 0,
            prompt: 'One',
            options: [
              { optionId: 'a', label: 'A' },
              { optionId: 'b', label: 'B' },
            ],
            correctOptionId: 'a',
            timeLimitSec: 60,
            basePoints: 500,
          },
          {
            questionId: 'dup_q',
            orderIndex: 1,
            prompt: 'Two',
            options: [
              { optionId: 'a', label: 'A' },
              { optionId: 'b', label: 'B' },
            ],
            correctOptionId: 'b',
            timeLimitSec: 60,
            basePoints: 500,
          },
        ],
      }),
    });
    expect(dupRes.status).toBe(400);

    const delRes = await SELF.fetch('http://localhost/api/question-packs/pack_systems_01', {
      method: 'DELETE',
      headers,
    });
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ deleted: true, packId: 'pack_systems_01' });
  });

  it('evaluates exact-match answers with whitespace/case normalization, enforces WINNERS_ONLY, and returns individual review via /my-results and admin /results', async () => {
    const headers = await adminHeaders();
    const createRes = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        requestId: 'req_exact_winners_01',
        title: 'Exact Match & Winners Only Finals',
        gameType: 'LIVE_QUIZ',
        mode: 'CUSTOM',
        resultRevealPolicy: 'WINNERS_ONLY',
        questions: [
          {
            questionId: 'q_exact_1',
            orderIndex: 0,
            questionType: 'EXACT_MATCH',
            prompt: 'What hash ring algorithm distributes keys across shards?',
            options: [],
            correctOptionId: 'Consistent Hashing',
            acceptedAnswers: ['Consistent Hashing', 'consistent hash'],
            explanation: 'Consistent hashing minimizes key remapping.',
            timeLimitSec: 45,
            basePoints: 300,
          },
        ],
        config: {
          customConfig: {
            scoringProfile: 'ACCURACY_PLUS_SPEED',
          },
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const { match } = (await createRes.json()) as { match: { matchId: string } };
    const matchId = match.matchId;

    await SELF.fetch(`http://localhost/api/matches/${matchId}/commands`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ commandId: 'c_open', command: 'OPEN_LOBBY' }),
    });

    const students: Array<{
      participantId: string;
      sessionToken: string;
      reconnectToken: string;
    }> = [];
    for (let i = 1; i <= 4; i++) {
      const jr = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: `Player ${i}`, studentId: `220010${i}` }),
      });
      expect(jr.status).toBe(201);
      students.push(
        (await jr.json()) as {
          participantId: string;
          sessionToken: string;
          reconnectToken: string;
        },
      );
    }

    const sockets = await Promise.all(
      students.map((s) => connectWsAuth(matchId, { sessionToken: s.sessionToken })),
    );

    await SELF.fetch(`http://localhost/api/matches/${matchId}/commands`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ commandId: 'c_start', command: 'START_MATCH' }),
    });

    const delivered = await sockets[0].nextMessage((m) => m.type === 'question.delivered');
    expect(delivered.question.questionType).toBe('EXACT_MATCH');
    expect(delivered.question.correctOptionId).toBeUndefined();
    expect(delivered.question.acceptedAnswers).toBeUndefined();

    // Players 1, 2, 3 submit normalized exact-match variants; Player 4 submits wrong text
    const submissions = ['  consistent   HASHING  ', 'CONSISTENT hash', 'consistent hashing', 'random tree'];
    for (let i = 0; i < 4; i++) {
      sockets[i].ws.send(
        JSON.stringify({
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: `msg_ans_${i}`,
          matchId,
          type: 'player.answer',
          questionId: 'q_exact_1',
          selectedOptionId: submissions[i],
          idempotencyKey: `idem_ans_${i}`,
        }),
      );
      const ack = await sockets[i].nextMessage((m) => m.type === 'answer.accepted');
      expect(ack.isCorrect).toBeUndefined(); // Hidden under WINNERS_ONLY before publish
    }

    await SELF.fetch(`http://localhost/api/matches/${matchId}/commands`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ commandId: 'c_end', command: 'END_MATCH' }),
    });

    // Before publish, 4th-place student cannot see scores or answers
    const prePubRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/my-results`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionToken: students[3].sessionToken }),
    });
    expect(prePubRes.status).toBe(200);
    const prePubBody = (await prePubRes.json()) as {
      revealed: boolean;
      myResult: { scoreMilli: number | null; rank: number | null };
      review: unknown[];
    };
    expect(prePubBody.revealed).toBe(false);
    expect(prePubBody.myResult.scoreMilli).toBeNull();
    expect(prePubBody.review).toEqual([]);

    // Publish results
    await SELF.fetch(`http://localhost/api/matches/${matchId}/commands`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ commandId: 'c_pub', command: 'PUBLISH_RESULTS' }),
    });

    // Player 4 reconnects / checks /my-results: sees only top 3 winners in public winners list,
    // PLUS their own rank #4, score 0, and full question review!
    const postPubRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/my-results`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionToken: students[3].sessionToken }),
    });
    expect(postPubRes.status).toBe(200);
    const postPubBody = (await postPubRes.json()) as {
      revealed: boolean;
      answersRevealed: boolean;
      winners: Array<{ rank: number }>;
      myResult: { rank: number; scoreMilli: number; totalParticipants: number };
      review: Array<{ isCorrect: boolean; selectedOptionId: string; acceptedAnswers: string[] }>;
    };
    expect(postPubBody.revealed).toBe(true);
    expect(postPubBody.answersRevealed).toBe(true);
    expect(postPubBody.winners.length).toBe(3);
    expect(postPubBody.winners.every((w) => w.rank <= 3)).toBe(true);
    expect(postPubBody.myResult.rank).toBe(4);
    expect(postPubBody.myResult.totalParticipants).toBe(4);
    expect(postPubBody.myResult.scoreMilli).toBe(0);
    expect(postPubBody.review[0].isCorrect).toBe(false);
    expect(postPubBody.review[0].selectedOptionId).toBe('random tree');
    expect(postPubBody.review[0].acceptedAnswers).toContain('Consistent Hashing');

    // Player 1 got ACCURACY_PLUS_SPEED (>= 300_000 pts)
    const p1Res = await SELF.fetch(`http://localhost/api/matches/${matchId}/my-results`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionToken: students[0].sessionToken }),
    });
    const p1Body = (await p1Res.json()) as {
      myResult: { scoreMilli: number };
      review: Array<{ isCorrect: boolean }>;
    };
    expect(p1Body.myResult.scoreMilli).toBeGreaterThanOrEqual(300_000);
    expect(p1Body.review[0].isCorrect).toBe(true);

    // Admin GET /results returns all 4 participants; unauthenticated request is rejected
    const unauthAdminRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/results`);
    expect(unauthAdminRes.status).toBe(401);

    const adminRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/results`, { headers });
    expect(adminRes.status).toBe(200);
    const adminBody = (await adminRes.json()) as { leaderboard: Array<{ rank: number }> };
    expect(adminBody.leaderboard).toHaveLength(4);

    // Admin archive retry endpoint handles unconfigured AWS cleanly without crashing live state
    const retryRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/archive-retry`, {
      method: 'POST',
      headers,
    });
    expect(retryRes.status).toBe(200);
  });

  it('authenticates single administrator via password, enforces PBKDF2 storage, blocks unauthenticated/registration routes, and handles session expiry & logout', async () => {
    const bootstrapPassword = getTestBootstrapPassword();

    // 1. Public health check remains accessible without admin authentication
    const healthRes = await SELF.fetch('http://localhost/health');
    expect(healthRes.status).toBe(200);

    // 2. Unauthenticated requests to protected admin routes are rejected with 401
    for (const req of [
      SELF.fetch('http://localhost/api/admin/me'),
      SELF.fetch('http://localhost/api/matches'),
      SELF.fetch('http://localhost/api/question-packs'),
      SELF.fetch('http://localhost/api/admin/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: bootstrapPassword,
          newPassword: 'UpdatedPassword!2026',
          confirmPassword: 'UpdatedPassword!2026',
        }),
      }),
    ]) {
      const res = await req;
      expect(res.status).toBe(401);
    }

    // 3. No registration / signup / token-minting endpoints exist
    for (const path of ['/api/admin/tokens', '/api/admin/register', '/api/admin/signup']) {
      const res = await SELF.fetch(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(404);
    }

    // 4. Wrong password is rejected with a generic 401 message (does not reveal bootstrap/account status)
    const wrongLogin = await loginAdminSession('WrongPassword!9999', {
      'CF-Connecting-IP': '198.51.100.10',
    });
    expect(wrongLogin.response.status).toBe(401);
    const wrongJson = (await wrongLogin.response.json()) as {
      error: { code: string; message: string };
    };
    expect(wrongJson.error.code).toBe('UNAUTHORIZED');
    expect(wrongJson.error.message.toLowerCase()).not.toContain('bootstrap');

    // 5. Successful login initializes salted PBKDF2-SHA256 hash in SQLite and sets HttpOnly cookie
    const { response: loginRes, cookiePair } = await loginAdminSession(bootstrapPassword, {
      'CF-Connecting-IP': '198.51.100.11',
    });
    expect(loginRes.status).toBe(200);
    const rawLoginBody = await loginRes.text();
    expect(rawLoginBody).not.toContain(bootstrapPassword);
    expect(rawLoginBody).not.toContain('pbkdf2_sha256');
    const loginBody = JSON.parse(rawLoginBody) as {
      authenticated: boolean;
      admin: { adminId: string; role: string; sessionId: string; expiresAtMs: number; issuedAtMs: number };
    };
    expect(loginBody.authenticated).toBe(true);
    expect(loginBody.admin.adminId).toBe('nimbus_admin');
    expect(loginBody.admin.role).toBe('ADMIN');
    expect(loginBody.admin.sessionId).toBeTruthy();
    expect(loginBody.admin.expiresAtMs - loginBody.admin.issuedAtMs).toBe(8 * 60 * 60 * 1000);

    const setCookie = loginRes.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toContain('nimbus_admin_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Max-Age=28800');

    // 6. Inspect GameCoordinator SQLite directly: PBKDF2 salted hash stored, plaintext never stored, and single-admin CHECK(id = 1) enforced
    const coordStub = env.GAME_COORDINATOR.getByName('global');
    await runInDurableObject(coordStub, async (_instance: GameCoordinator, state) => {
      const credRows = state.storage.sql
        .exec('SELECT id, admin_id, password_hash, password_version FROM admin_credentials')
        .toArray() as Array<{
          id: number;
          admin_id: string;
          password_hash: string;
          password_version: number;
        }>;
      expect(credRows).toHaveLength(1);
      expect(credRows[0].id).toBe(1);
      expect(credRows[0].password_hash).toMatch(/^pbkdf2_sha256\$100000\$/);
      expect(credRows[0].password_hash).not.toContain(bootstrapPassword);

      // Attempting to insert a second administrator row violates CHECK (id = 1)
      expect(() =>
        state.storage.sql.exec(
          `INSERT INTO admin_credentials (id, admin_id, password_hash, password_version, initialized_at_ms, updated_at_ms)
           VALUES (2, 'second_admin', 'pbkdf2_sha256$100000$aa$bb', 1, 1, 1)`,
        ),
      ).toThrow();
    });

    // 7. Cookie authenticates /api/admin/me cleanly
    const meRes = await SELF.fetch('http://localhost/api/admin/me', {
      headers: { Cookie: cookiePair },
    });
    expect(meRes.status).toBe(200);
    expect((await meRes.json()) as { admin: { adminId: string } }).toMatchObject({
      admin: { adminId: 'nimbus_admin' },
    });

    // 8. Logout revokes session server-side, clears cookie, and rejects replay
    const logoutRes = await SELF.fetch('http://localhost/api/admin/logout', {
      method: 'POST',
      headers: { Cookie: cookiePair },
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('Set-Cookie')).toContain('Max-Age=0');

    const replayAfterLogout = await SELF.fetch('http://localhost/api/admin/me', {
      headers: { Cookie: cookiePair },
    });
    expect(replayAfterLogout.status).toBe(401);

    // 9. Session expiration invalidates cookie server-side
    const { response: login2, cookiePair: cookie2 } = await loginAdminSession(bootstrapPassword, {
      'CF-Connecting-IP': '198.51.100.12',
    });
    expect(login2.status).toBe(200);
    const login2Json = (await login2.json()) as { admin: { sessionId: string } };
    await runInDurableObject(coordStub, async (_instance: GameCoordinator, state) => {
      state.storage.sql.exec(
        'UPDATE admin_sessions SET expires_at_ms = ? WHERE session_id = ?',
        Date.now() - 1_000,
        login2Json.admin.sessionId,
      );
    });
    const expiredCheck = await SELF.fetch('http://localhost/api/admin/me', {
      headers: { Cookie: cookie2 },
    });
    expect(expiredCheck.status).toBe(401);
  });

  it('enforces persistent login rate limiting, password change policy, full session invalidation, and CORS origin checks', async () => {
    const bootstrapPassword = getTestBootstrapPassword();
    const newStrongPassword = 'NimbusRotatedStrong!2026';

    // 1. Open two independent active administrator sessions (simulating two browsers/devices)
    const sessionA = await loginAdminSession(bootstrapPassword, {
      'CF-Connecting-IP': '198.51.100.20',
    });
    const sessionB = await loginAdminSession(bootstrapPassword, {
      'CF-Connecting-IP': '198.51.100.21',
    });
    expect(sessionA.response.status).toBe(200);
    expect(sessionB.response.status).toBe(200);

    // 2. Repeated failed attempts from an attacker IP trigger persistent 429 rate limiting after 5 failures
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const bad = await loginAdminSession('IncorrectAttempt!2026', {
        'CF-Connecting-IP': '203.0.113.77',
      });
      expect(bad.response.status).toBe(401);
    }
    const sixthBad = await loginAdminSession('IncorrectAttempt!2026', {
      'CF-Connecting-IP': '203.0.113.77',
    });
    expect(sixthBad.response.status).toBe(429);
    expect(Number(sixthBad.response.headers.get('Retry-After'))).toBeGreaterThan(0);

    // Even a valid password from the locked-out IP is blocked while locked
    const lockedAttempt = await loginAdminSession(bootstrapPassword, {
      'CF-Connecting-IP': '203.0.113.77',
    });
    expect(lockedAttempt.response.status).toBe(429);
    expect(Number(lockedAttempt.response.headers.get('Retry-After'))).toBeGreaterThan(0);

    // 3. Password change rejects wrong current password and weak/mismatched new passwords
    const wrongCurrentRes = await SELF.fetch('http://localhost/api/admin/change-password', {
      method: 'POST',
      headers: { Cookie: sessionA.cookiePair, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentPassword: 'NotTheCurrentPassword!1',
        newPassword: newStrongPassword,
        confirmPassword: newStrongPassword,
      }),
    });
    expect(wrongCurrentRes.status).toBe(401);

    for (const badPayload of [
      { currentPassword: bootstrapPassword, newPassword: 'short', confirmPassword: 'short' },
      {
        currentPassword: bootstrapPassword,
        newPassword: 'onlylowercasecharacters',
        confirmPassword: 'onlylowercasecharacters',
      },
      {
        currentPassword: bootstrapPassword,
        newPassword: newStrongPassword,
        confirmPassword: 'MismatchPassword!2026',
      },
    ]) {
      const weakRes = await SELF.fetch('http://localhost/api/admin/change-password', {
        method: 'POST',
        headers: { Cookie: sessionA.cookiePair, 'Content-Type': 'application/json' },
        body: JSON.stringify(badPayload),
      });
      expect(weakRes.status).toBe(400);
    }

    // 4. Valid password change succeeds, clears cookie, and invalidates ALL active sessions (A and B)
    const changeRes = await SELF.fetch('http://localhost/api/admin/change-password', {
      method: 'POST',
      headers: { Cookie: sessionA.cookiePair, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentPassword: bootstrapPassword,
        newPassword: newStrongPassword,
        confirmPassword: newStrongPassword,
      }),
    });
    expect(changeRes.status).toBe(200);
    expect(changeRes.headers.get('Set-Cookie')).toContain('Max-Age=0');
    const changeText = await changeRes.text();
    expect(changeText).not.toContain(bootstrapPassword);
    expect(changeText).not.toContain(newStrongPassword);

    expect(
      (await SELF.fetch('http://localhost/api/admin/me', { headers: { Cookie: sessionA.cookiePair } }))
        .status,
    ).toBe(401);
    expect(
      (await SELF.fetch('http://localhost/api/admin/me', { headers: { Cookie: sessionB.cookiePair } }))
        .status,
    ).toBe(401);

    // 5. Old bootstrap password no longer works; new password works cleanly
    const oldPasswordLogin = await loginAdminSession(bootstrapPassword, {
      'CF-Connecting-IP': '198.51.100.30',
    });
    expect(oldPasswordLogin.response.status).toBe(401);

    const newPasswordLogin = await loginAdminSession(newStrongPassword, {
      'CF-Connecting-IP': '198.51.100.31',
      Origin: 'http://localhost:5173',
    });
    expect(newPasswordLogin.response.status).toBe(200);
    expect(newPasswordLogin.response.headers.get('Access-Control-Allow-Origin')).toBe(
      'http://localhost:5173',
    );
    expect(newPasswordLogin.response.headers.get('Access-Control-Allow-Credentials')).toBe('true');

    // 6. Disallowed Origin is rejected with 403 and no CORS allow header
    const badOriginRes = await SELF.fetch('http://localhost/api/admin/me', {
      headers: {
        Cookie: newPasswordLogin.cookiePair,
        Origin: 'https://untrusted.example.org',
      },
    });
    expect(badOriginRes.status).toBe(403);
    expect(badOriginRes.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('enforces private authorized student roster verification without leaking student IDs publicly', async () => {
    const headers = await adminHeaders();
    const createRes = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        requestId: 'req_roster_verify_01',
        title: 'Authorized Roster Verification Quiz',
        gameType: 'LIVE_QUIZ',
        mode: 'COMPETITION',
        resultRevealPolicy: 'IMMEDIATE',
        config: {
          officialTimeLimitSec: 60,
          requireRosterVerification: true,
          authorizedRoster: [
            { studentId: 'O229901', fullName: 'TEST STUDENT ONE', rollNumber: '1', branch: 'CS', section: 'Section-1' },
            { studentId: 'O239902', fullName: 'TEST STUDENT TWO', rollNumber: '2', branch: 'AIML' },
          ],
        },
        questions: [
          {
            questionId: 'q_roster_1',
            orderIndex: 0,
            prompt: 'Which HTTP code means Forbidden?',
            options: [
              { optionId: 'a', label: '401' },
              { optionId: 'b', label: '403' },
            ],
            correctOptionId: 'b',
            explanation: '403 is Forbidden.',
            timeLimitSec: 60,
            basePoints: 500,
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const { match } = (await createRes.json()) as { match: { matchId: string } };
    const matchId = match.matchId;

    await SELF.fetch(`http://localhost/api/matches/${matchId}/commands`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ commandId: 'c_r_open', command: 'OPEN_LOBBY' }),
    });

    // Public status signals verification requirement without leaking any roster entries
    const pubRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/public-status`);
    expect(pubRes.status).toBe(200);
    const pubText = await pubRes.text();
    expect(pubText).toContain('"rosterVerificationRequired":true');
    expect(pubText).not.toContain('O229901');
    expect(pubText).not.toContain('TEST STUDENT ONE');

    // Submitting a class Roll Number ("1") instead of Student ID fails clearly
    const rollJoin = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'TEST STUDENT ONE', studentId: '1' }),
    });
    expect(rollJoin.status).toBe(400);
    expect((await rollJoin.json() as { error: { message: string } }).error.message).toMatch(/Roll Number/i);

    // Unlisted student ID rejected
    const unknownJoin = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Unknown Person', studentId: 'O229999' }),
    });
    expect(unknownJoin.status).toBe(403);

    // Name mismatch against authorized ID rejected
    const wrongNameJoin = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Someone Else', studentId: 'O229901' }),
    });
    expect(wrongNameJoin.status).toBe(403);

    // Authorized student joins cleanly (case-insensitive campus ID normalization)
    const validJoin = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Test Student One', studentId: 'o229901' }),
    });
    expect(validJoin.status).toBe(201);
    const validJoined = (await validJoin.json()) as { sessionToken: string };

    // Admin roster-status shows aggregate counts only
    const rosterStatusRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/roster-status`, {
      headers,
    });
    expect(rosterStatusRes.status).toBe(200);
    expect(await rosterStatusRes.json()).toMatchObject({
      required: true,
      totalAuthorized: 2,
      verifiedCount: 1,
    });

    // Personal result identity verification rejects wrong studentId and allows matching studentId
    const mismatchRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/my-results`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionToken: validJoined.sessionToken, studentId: 'O239902' }),
    });
    expect(mismatchRes.status).toBe(403);

    const matchedRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/my-results`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionToken: validJoined.sessionToken, studentId: 'O229901' }),
    });
    expect(matchedRes.status).toBe(200);
  });
});
