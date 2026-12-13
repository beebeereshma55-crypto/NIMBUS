import { env, reset, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { signAdminToken } from '../src/auth/admin-auth';
import { WS_PROTOCOL_VERSION } from '../src/protocol/ws-protocol';

async function adminHeaders(adminId = 'admin_qb_01'): Promise<HeadersInit> {
  const secret = (env as unknown as { ADMIN_AUTH_SECRET: string }).ADMIN_AUTH_SECRET;
  const token = await signAdminToken({
    adminId,
    secret,
    expiresAtMs: Date.now() + 180_000,
  });
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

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
});
