import {
  env,
  reset,
  runInDurableObject,
  SELF,
} from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { signAdminToken } from '../src/auth/admin-auth';
import type { ArchiveMatchInput } from '../src/archive/types';
import type { GameRoom } from '../src/durable-objects/game-room';
import { WS_PROTOCOL_VERSION } from '../src/protocol/ws-protocol';

async function adminHeaders(adminId = 'admin_tug_01'): Promise<HeadersInit> {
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

function makeTugQuestions(count = 4, timeLimitSec = 30, basePoints = 100) {
  return Array.from({ length: count }, (_, idx) => ({
    questionId: `tq_${String(idx + 1).padStart(4, '0')}`,
    orderIndex: idx,
    prompt: `Tug Question ${idx + 1}`,
    options: [
      { optionId: 'a', label: 'Choice A' },
      { optionId: 'b', label: 'Choice B' },
    ],
    correctOptionId: idx % 2 === 0 ? 'a' : 'b',
    explanation: `Tug explanation ${idx + 1}`,
    timeLimitSec,
    basePoints,
  }));
}

async function createTugMatch(params: {
  requestId: string;
  questionCount?: number;
  timeLimitSec?: number;
  basePoints?: number;
  resultRevealPolicy?: 'IMMEDIATE' | 'SCORE_ONLY' | 'AFTER_MATCH_END' | 'AFTER_ADMIN_PUBLISH';
  config?: Record<string, unknown>;
  mode?: 'COMPETITION' | 'CUSTOM';
}) {
  const headers = await adminHeaders();
  const res = await SELF.fetch('http://localhost/api/matches', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      requestId: params.requestId,
      title: 'Tug of War Stage 3 Test',
      gameType: 'TUG_OF_WAR',
      mode: params.mode ?? 'COMPETITION',
      resultRevealPolicy: params.resultRevealPolicy ?? 'AFTER_ADMIN_PUBLISH',
      questions: makeTugQuestions(
        params.questionCount ?? 4,
        params.timeLimitSec ?? 30,
        params.basePoints ?? 100,
      ),
      ...(params.config ? { config: params.config } : {}),
    }),
  });
  return { res, headers };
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

async function joinPlayer(
  matchId: string,
  displayName: string,
  studentId: string,
  teamId?: 'A' | 'B',
) {
  return SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      displayName,
      studentId,
      ...(teamId ? { teamId } : {}),
    }),
  });
}

const activeSockets: WebSocket[] = [];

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
  activeSockets.push(ws);

  const nextMessage = (
    predicate: (m: Record<string, any>) => boolean = () => true,
    timeoutMs = 10_000,
  ) => {
    const existing = messages.find(predicate);
    if (existing) {
      return Promise.resolve(existing);
    }
    const callerStack = new Error('Timed out waiting for WS message').stack;
    return new Promise<Record<string, any>>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Error(
          `Timed out waiting for WS message (seen types: ${messages.map((m) => m.type).join(',')})`,
        );
        err.stack = callerStack;
        reject(err);
      }, timeoutMs);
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
  const validated = await nextMessage((m) => m.type === 'auth.validated');
  const snapshot = await nextMessage((m) => m.type === 'reconnect.snapshot');

  return { ws, messages, nextMessage, validated, snapshot };
}

describe('Phase 5 Stage 3 — Tug of War GameRoom Integration (Miniflare DO)', () => {
  beforeEach(async () => {
    while (activeSockets.length > 0) {
      const sock = activeSockets.pop();
      try {
        sock?.close(1000, 'Test cleanup');
      } catch {
        // Ignore already-closed sockets.
      }
    }
    await reset();
  });

  it('enforces Team A/B 1–5 capacities, rejects invalid joins, and requires both teams to start', async () => {
    const { res, headers } = await createTugMatch({
      requestId: 'req_tug_capacity_01',
      questionCount: 2,
    });
    expect(res.status).toBe(201);
    const { match } = (await res.json()) as { match: { matchId: string } };
    const matchId = match.matchId;

    await sendHostCommand(matchId, headers, { commandId: 'c_open', command: 'OPEN_LOBBY' });

    // Missing teamId rejected
    const missingTeam = await joinPlayer(matchId, 'No Team', '2300101');
    expect(missingTeam.status).toBe(400);

    // Join 1 player on Team A -> start fails because Team B has 0 players
    const a1 = await joinPlayer(matchId, 'Alpha 1', '2300102', 'A');
    expect(a1.status).toBe(201);

    const startWithoutB = await sendHostCommand(matchId, headers, {
      commandId: 'c_start_no_b',
      command: 'START_MATCH',
    });
    expect(startWithoutB.status).toBe(409);

    // Fill Team A to 5 players and reject 6th
    for (let i = 2; i <= 5; i++) {
      const r = await joinPlayer(matchId, `Alpha ${i}`, `230010${i + 1}`, 'A');
      expect(r.status).toBe(201);
    }
    const sixthA = await joinPlayer(matchId, 'Alpha 6', '2300109', 'A');
    expect(sixthA.status).toBe(409);

    // Join Team B -> start now succeeds; NEXT_QUESTION is rejected
    const b1 = await joinPlayer(matchId, 'Beta 1', '2300201', 'B');
    expect(b1.status).toBe(201);

    const startOk = await sendHostCommand(matchId, headers, {
      commandId: 'c_start_ok',
      command: 'START_MATCH',
    });
    expect(startOk.status).toBe(200);

    const nextQ = await sendHostCommand(matchId, headers, {
      commandId: 'c_next_q',
      command: 'NEXT_QUESTION',
    });
    expect(nextQ.status).toBe(409);
  });

  it('rejects unique allocation when fewer questions than team size, and balances uneven counts with mirrored slots & rotating remainder across matches', async () => {
    // Insufficient questions (2 questions for 3v3 teams -> 409 INSUFFICIENT_QUESTIONS)
    const insufficient = await createTugMatch({
      requestId: 'req_tug_unique_invalid_01',
      questionCount: 2,
      mode: 'CUSTOM',
      config: { questionDistributionMode: 'UNIQUE_PER_PLAYER' },
    });
    expect(insufficient.res.status).toBe(201);
    const mBad = ((await insufficient.res.json()) as { match: { matchId: string } }).match;
    await sendHostCommand(mBad.matchId, insufficient.headers, { commandId: 'c_u_bad_open', command: 'OPEN_LOBBY' });
    for (const [i, team] of ['A', 'A', 'A', 'B', 'B', 'B'].entries()) {
      expect((await joinPlayer(mBad.matchId, `BadU ${i}`, `230040${i + 1}`, team as 'A' | 'B')).status).toBe(201);
    }
    const startBad = await sendHostCommand(mBad.matchId, insufficient.headers, {
      commandId: 'c_unique_start_invalid',
      command: 'START_MATCH',
    });
    expect(startBad.status).toBe(409);
    expect(await startBad.json()).toMatchObject({
      error: { code: 'INSUFFICIENT_QUESTIONS' },
    });
    await sendHostCommand(mBad.matchId, insufficient.headers, { commandId: 'c_u_bad_cancel', command: 'CANCEL_MATCH' });

    // Match 1 with 5 questions across 2v2 teams -> balanced [3, 2] per team with offset 0
    const m1Res = await createTugMatch({
      requestId: 'req_tug_unique_rot_01',
      questionCount: 5,
      mode: 'CUSTOM',
      config: { questionDistributionMode: 'UNIQUE_PER_PLAYER' },
    });
    expect(m1Res.res.status).toBe(201);
    const m1 = ((await m1Res.res.json()) as { match: { matchId: string } }).match;
    await sendHostCommand(m1.matchId, m1Res.headers, { commandId: 'c_rot1_open', command: 'OPEN_LOBBY' });
    for (const [i, team] of ['A', 'A', 'B', 'B'].entries()) {
      expect((await joinPlayer(m1.matchId, `Rot1 ${i}`, `230042${i + 1}`, team as 'A' | 'B')).status).toBe(201);
    }
    expect((await sendHostCommand(m1.matchId, m1Res.headers, { commandId: 'c_rot1_start', command: 'START_MATCH' })).status).toBe(200);
    const room1 = (env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }).GAME_ROOM.getByName(m1.matchId);
    const snap1 = await room1.getEngineSnapshot();
    expect(snap1.uniqueAllocationSummary).toEqual({
      teamASlotCounts: [3, 2],
      teamBSlotCounts: [3, 2],
      remainderRotationOffset: 0,
      balanced: true,
      exactDivisible: false,
    });
    await sendHostCommand(m1.matchId, m1Res.headers, { commandId: 'c_rot1_end', command: 'END_MATCH' });

    // Match 2 with 5 questions across 2v2 teams -> rotates remainder to slot 1: [2, 3]!
    const m2Res = await createTugMatch({
      requestId: 'req_tug_unique_rot_02',
      questionCount: 5,
      mode: 'CUSTOM',
      config: { questionDistributionMode: 'UNIQUE_PER_PLAYER' },
    });
    expect(m2Res.res.status).toBe(201);
    const m2 = ((await m2Res.res.json()) as { match: { matchId: string } }).match;
    await sendHostCommand(m2.matchId, m2Res.headers, { commandId: 'c_rot2_open', command: 'OPEN_LOBBY' });
    for (const [i, team] of ['A', 'A', 'B', 'B'].entries()) {
      expect((await joinPlayer(m2.matchId, `Rot2 ${i}`, `230043${i + 1}`, team as 'A' | 'B')).status).toBe(201);
    }
    expect((await sendHostCommand(m2.matchId, m2Res.headers, { commandId: 'c_rot2_start', command: 'START_MATCH' })).status).toBe(200);
    const room2 = (env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }).GAME_ROOM.getByName(m2.matchId);
    const snap2 = await room2.getEngineSnapshot();
    expect(snap2.uniqueAllocationSummary).toEqual({
      teamASlotCounts: [2, 3],
      teamBSlotCounts: [2, 3],
      remainderRotationOffset: 1,
      balanced: true,
      exactDivisible: false,
    });
  });

  it('persists mirrored per-slot unique allocations at start and exposes the configured mode in snapshots', async () => {
    const { res, headers } = await createTugMatch({
      requestId: 'req_tug_unique_valid_01',
      questionCount: 8,
      mode: 'CUSTOM',
      config: { questionDistributionMode: 'UNIQUE_PER_PLAYER' },
    });
    expect(res.status).toBe(201);
    const { match } = (await res.json()) as { match: { matchId: string } };
    await sendHostCommand(match.matchId, headers, { commandId: 'c_unique_valid_open', command: 'OPEN_LOBBY' });
    for (const [i, team] of ['A', 'A', 'B', 'B'].entries()) {
      const joined = await joinPlayer(match.matchId, `Unique ${i}`, `230041${i + 1}`, team as 'A' | 'B');
      expect(joined.status).toBe(201);
    }
    const started = await sendHostCommand(match.matchId, headers, { commandId: 'c_unique_valid_start', command: 'START_MATCH' });
    expect(started.status).toBe(200);
    const roomStub = (env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }).GAME_ROOM.getByName(match.matchId);
    const snapshot = await roomStub.getEngineSnapshot();
    expect(snapshot.questionDistributionMode).toBe('UNIQUE_PER_PLAYER');
    const assignments = await runInDurableObject(roomStub, (_inst, state) =>
      state.storage.sql.exec<{ team_id: string; question_order_json: string }>(
        'SELECT team_id, question_order_json FROM participants ORDER BY joined_at_ms ASC, participant_id ASC',
      ).toArray().map((row) => ({ teamId: row.team_id, questions: JSON.parse(row.question_order_json!) as string[] })),
    );
    expect(assignments).toHaveLength(4);
    expect(assignments.every((row) => row.questions.length === 4)).toBe(true);
    const teamA = assignments.filter((a) => a.teamId === 'A');
    const teamB = assignments.filter((a) => a.teamId === 'B');
    // Each team covers all 8 questions uniquely, and slot 0 / slot 1 mirror between teams!
    expect(new Set(teamA.flatMap((a) => a.questions)).size).toBe(8);
    expect(new Set(teamB.flatMap((a) => a.questions)).size).toBe(8);
    expect([...teamA[0].questions].sort()).toEqual([...teamB[0].questions].sort());
    expect([...teamA[1].questions].sort()).toEqual([...teamB[1].questions].sort());
  });

  it('persists independent shuffled orders at join, keeps order stable across reconnect, and rejects out-of-order, duplicate, and late answers', async () => {
    const { res, headers } = await createTugMatch({
      requestId: 'req_tug_shuffle_01',
      questionCount: 6,
      timeLimitSec: 30,
      basePoints: 100,
      resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
      config: { defaultRoundGraceMs: 0 },
    });
    expect(res.status).toBe(201);
    const { match } = (await res.json()) as { match: { matchId: string } };
    const matchId = match.matchId;

    await sendHostCommand(matchId, headers, { commandId: 'c_open', command: 'OPEN_LOBBY' });

    const pA1 = (await (await joinPlayer(matchId, 'A1', '2300301', 'A')).json()) as {
      participantId: string;
      sessionToken: string;
      reconnectToken: string;
    };
    const pA2 = (await (await joinPlayer(matchId, 'A2', '2300302', 'A')).json()) as {
      participantId: string;
      sessionToken: string;
    };
    const pB1 = (await (await joinPlayer(matchId, 'B1', '2300303', 'B')).json()) as {
      participantId: string;
      sessionToken: string;
    };

    const roomStub = (
      env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }
    ).GAME_ROOM.getByName(matchId);

    const orders = await runInDurableObject(roomStub, (_inst, state) => {
      return state.storage.sql
        .exec<{ participant_id: string; question_order_json: string }>(
          'SELECT participant_id, question_order_json FROM participants ORDER BY participant_id ASC',
        )
        .toArray();
    });
    expect(orders.length).toBe(3);
    const orderByPid = new Map(
      orders.map((r) => [r.participant_id, JSON.parse(r.question_order_json) as string[]]),
    );
    const a1Order = orderByPid.get(pA1.participantId)!;
    const a2Order = orderByPid.get(pA2.participantId)!;
    const b1Order = orderByPid.get(pB1.participantId)!;
    expect(a1Order.length).toBe(6);
    expect(new Set([JSON.stringify(a1Order), JSON.stringify(a2Order), JSON.stringify(b1Order)]).size).toBeGreaterThan(1);

    const wsA1 = await connectWsAuth(matchId, { sessionToken: pA1.sessionToken });
    const wsB1 = await connectWsAuth(matchId, { sessionToken: pB1.sessionToken });

    await sendHostCommand(matchId, headers, { commandId: 'c_start', command: 'START_MATCH' });

    const qA1 = await wsA1.nextMessage((m) => m.type === 'question.delivered');
    const qB1 = await wsB1.nextMessage((m) => m.type === 'question.delivered');
    expect(qA1.question.questionId).toBe(a1Order[0]);
    expect(qB1.question.questionId).toBe(b1Order[0]);

    // Submitting wrong/other player's questionId fails
    const wrongTargetQ = a1Order[1];
    wsA1.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_wrong_order',
        matchId,
        type: 'player.answer',
        questionId: wrongTargetQ,
        selectedOptionId: 'a',
        idempotencyKey: 'idem_wrong_order',
      }),
    );
    const rejectedOrder = await wsA1.nextMessage(
      (m) => m.type === 'answer.rejected' && m.questionId === wrongTargetQ,
    );
    expect(rejectedOrder.reasonCode).toBe('QUESTION_NOT_ACTIVE');

    // Submit correct answer for step 0
    const q0Idx = Number(a1Order[0].slice(-1)) - 1;
    const q0Correct = q0Idx % 2 === 0 ? 'a' : 'b';
    wsA1.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_step0',
        matchId,
        type: 'player.answer',
        questionId: a1Order[0],
        selectedOptionId: q0Correct,
        idempotencyKey: 'idem_step0',
      }),
    );
    const acc0 = await wsA1.nextMessage(
      (m) => m.type === 'answer.accepted' && m.idempotencyKey === 'idem_step0',
    );
    expect(acc0.duplicate).toBe(false);
    expect(acc0.isCorrect).toBeUndefined();
    expect(acc0.scoreDeltaMilli).toBeUndefined();
    expect(acc0.nextQuestion?.questionId).toBe(a1Order[1]);
    expect(acc0.participantCompleted).toBe(false);

    // Duplicate idempotencyKey returns cached nextQuestion without re-scoring
    wsA1.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_step0_dup',
        matchId,
        type: 'player.answer',
        questionId: a1Order[0],
        selectedOptionId: q0Correct,
        idempotencyKey: 'idem_step0',
      }),
    );
    const dup0 = await wsA1.nextMessage(
      (m) => m.type === 'answer.accepted' && m.duplicate === true,
    );
    expect(dup0.nextQuestion?.questionId).toBe(a1Order[1]);

    // Disconnect and reconnect A1 -> disconnected_at_ms set then cleared, exact same next question restored
    wsA1.ws.close(1000, 'Refresh');
    await new Promise((r) => setTimeout(r, 25));

    const wsA1Reconnected = await connectWsAuth(matchId, {
      reconnectToken: wsA1.validated.reconnectToken as string,
    });
    expect(wsA1Reconnected.snapshot.currentQuestion?.questionId).toBe(a1Order[1]);
    expect(wsA1Reconnected.snapshot.tugState).toBeUndefined();

    const persistedAfterReconnect = await runInDurableObject(roomStub, (_inst, state) => {
      return state.storage.sql
        .exec<{ question_order_json: string; current_step_index: number; disconnected_at_ms: number | null }>(
          'SELECT question_order_json, current_step_index, disconnected_at_ms FROM participants WHERE participant_id = ?',
          pA1.participantId,
        )
        .one();
    });
    expect(JSON.parse(persistedAfterReconnect.question_order_json)).toEqual(a1Order);
    expect(persistedAfterReconnect.current_step_index).toBe(1);
    expect(persistedAfterReconnect.disconnected_at_ms).toBeNull();

    // Expire server deadline and verify late answer rejection
    await runInDurableObject(roomStub, (_inst, state) => {
      state.storage.sql.exec('UPDATE active_round SET deadline_at_ms = ? WHERE id = 1', Date.now() - 500);
    });
    wsA1Reconnected.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_late',
        matchId,
        type: 'player.answer',
        questionId: a1Order[1],
        selectedOptionId: 'a',
        idempotencyKey: 'idem_late',
      }),
    );
    const lateReject = await wsA1Reconnected.nextMessage(
      (m) => m.type === 'answer.rejected' && m.idempotencyKey === 'idem_late',
    );
    expect(lateReject.reasonCode).toBe('ANSWER_DEADLINE_PASSED');
  });

  it('publishes coalesced tugState to HOST while hiding scores from players until PUBLISH_RESULTS and enqueues archive tugOfWarOutcome', async () => {
    const { res, headers } = await createTugMatch({
      requestId: 'req_tug_host_archive_01',
      questionCount: 3,
      timeLimitSec: 30,
      basePoints: 100,
      resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
      config: { leaderboardCoalesceMs: 0 },
    });
    expect(res.status).toBe(201);
    const { match } = (await res.json()) as { match: { matchId: string } };
    const matchId = match.matchId;

    await sendHostCommand(matchId, headers, { commandId: 'c_open', command: 'OPEN_LOBBY' });
    const pA = (await (await joinPlayer(matchId, 'TeamA Player', '2300401', 'A')).json()) as {
      participantId: string;
      sessionToken: string;
    };
    const pB = (await (await joinPlayer(matchId, 'TeamB Player', '2300402', 'B')).json()) as {
      participantId: string;
      sessionToken: string;
    };
    const hostSess = (await (
      await SELF.fetch(`http://localhost/api/matches/${matchId}/host-session`, {
        method: 'POST',
        headers,
      })
    ).json()) as { sessionToken: string };

    const wsHost = await connectWsAuth(matchId, { sessionToken: hostSess.sessionToken });
    const wsA = await connectWsAuth(matchId, { sessionToken: pA.sessionToken });
    const wsB = await connectWsAuth(matchId, { sessionToken: pB.sessionToken });

    await sendHostCommand(matchId, headers, { commandId: 'c_start', command: 'START_MATCH' });

    const hostMatchState = await wsHost.nextMessage(
      (m) => m.type === 'match.state' && m.status === 'IN_PROGRESS',
    );
    expect(hostMatchState.tugState?.ropePosition).toBe(0);
    expect(hostMatchState.tugState?.teams.A.playerCount).toBe(1);
    expect(hostMatchState.tugState?.teams.B.playerCount).toBe(1);

    const playerMatchState = await wsA.nextMessage(
      (m) => m.type === 'match.state' && m.status === 'IN_PROGRESS',
    );
    expect(playerMatchState.tugState).toBeUndefined();

    // P_A completes all 3 questions: 2 correct (+200_000), 1 wrong
    let currA = (await wsA.nextMessage((m) => m.type === 'question.delivered')).question;
    for (let i = 0; i < 3; i++) {
      const idx = Number(currA.questionId.slice(-1)) - 1;
      const correctOpt = idx % 2 === 0 ? 'a' : 'b';
      const chosen = i < 2 ? correctOpt : correctOpt === 'a' ? 'b' : 'a';
      wsA.ws.send(
        JSON.stringify({
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: `m_a_${i}`,
          matchId,
          type: 'player.answer',
          questionId: currA.questionId,
          selectedOptionId: chosen,
          idempotencyKey: `idem_a_${i}`,
        }),
      );
      const ack = await wsA.nextMessage(
        (m) => m.type === 'answer.accepted' && m.idempotencyKey === `idem_a_${i}`,
      );
      if (i < 2) {
        expect(ack.participantCompleted).toBe(false);
        currA = ack.nextQuestion;
      } else {
        expect(ack.participantCompleted).toBe(true);
        expect(ack.nextQuestion).toBeNull();
      }
    }

    // P_B answers 1 wrong question
    const currB = (await wsB.nextMessage((m) => m.type === 'question.delivered')).question;
    const idxB0 = Number(currB.questionId.slice(-1)) - 1;
    const wrongOptB0 = idxB0 % 2 === 0 ? 'b' : 'a';
    wsB.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_b_0',
        matchId,
        type: 'player.answer',
        questionId: currB.questionId,
        selectedOptionId: wrongOptB0,
        idempotencyKey: 'idem_b_0',
      }),
    );
    await wsB.nextMessage((m) => m.type === 'answer.accepted' && m.idempotencyKey === 'idem_b_0');

    // Coalesced leaderboard update reached host (NOT player before publish)
    const hostLb = await wsHost.nextMessage(
      (m) => m.type === 'leaderboard.updated' && m.tugState?.teams.A.totalScoreMilli === 200_000,
    );
    expect(hostLb.tugState.teams.B.totalScoreMilli).toBe(0);
    expect(hostLb.tugState.leadingTeamId).toBe('A');
    expect(hostLb.tugState.ropePosition).toBeGreaterThan(0);
    expect(wsA.messages.some((m) => m.type === 'leaderboard.updated')).toBe(false);

    // End match -> inspect archive outbox payload
    const endRes = await sendHostCommand(matchId, headers, {
      commandId: 'c_end',
      command: 'END_MATCH',
    });
    expect(endRes.status).toBe(200);

    const roomStub = (
      env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }
    ).GAME_ROOM.getByName(matchId);

    const outboxJson = await runInDurableObject(roomStub, (_inst, state) => {
      return state.storage.sql
        .exec<{ archive_payload_json: string; status: string }>(
          'SELECT archive_payload_json, status FROM archive_outbox WHERE id = 1',
        )
        .one();
    });
    expect(['PENDING', 'RETRY_PENDING']).toContain(outboxJson.status);
    const archivePayload = JSON.parse(outboxJson.archive_payload_json) as ArchiveMatchInput;
    expect(archivePayload.summary.tugOfWarOutcome).toEqual({
      teams: {
        A: expect.objectContaining({
          teamId: 'A',
          playerCount: 1,
          scoreMilli: 200_000,
        }),
        B: expect.objectContaining({
          teamId: 'B',
          playerCount: 1,
          scoreMilli: 0,
        }),
      },
      winnerTeamId: 'A',
      tieBreakOutcome: 'HIGHER_SCORE',
      ropeFinalPosition: expect.any(Number),
    });
    expect(archivePayload.summary.tugOfWarOutcome!.ropeFinalPosition).toBeGreaterThan(0);

    // Publish results -> players now receive tugState
    await sendHostCommand(matchId, headers, {
      commandId: 'c_pub',
      command: 'PUBLISH_RESULTS',
    });
    const playerPublishedLb = await wsA.nextMessage(
      (m) => m.type === 'leaderboard.updated' && m.tugState?.teams.A.totalScoreMilli === 200_000,
    );
    expect(playerPublishedLb.tugState.leadingTeamId).toBe('A');
  });

  it('preserves participant progress and active answer timing across PAUSE/RESUME and INTERRUPT/RECOVER', async () => {
    const { res, headers } = await createTugMatch({
      requestId: 'req_tug_pause_recover_01',
      questionCount: 3,
      timeLimitSec: 60,
      basePoints: 100,
    });
    expect(res.status).toBe(201);
    const { match } = (await res.json()) as { match: { matchId: string } };
    const matchId = match.matchId;

    await sendHostCommand(matchId, headers, { commandId: 'c_open', command: 'OPEN_LOBBY' });
    const pA = (await (await joinPlayer(matchId, 'TeamA P1', '2300501', 'A')).json()) as {
      participantId: string;
      sessionToken: string;
    };
    await joinPlayer(matchId, 'TeamB P1', '2300502', 'B');

    const wsA = await connectWsAuth(matchId, { sessionToken: pA.sessionToken });
    await sendHostCommand(matchId, headers, { commandId: 'c_start', command: 'START_MATCH' });
    const q0 = (await wsA.nextMessage((m) => m.type === 'question.delivered')).question;

    const roomStub = (
      env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }
    ).GAME_ROOM.getByName(matchId);

    // Simulate 5s elapsed before pause
    await runInDurableObject(roomStub, (_inst, state) => {
      state.storage.sql.exec(
        'UPDATE participants SET current_question_started_at_ms = ? WHERE participant_id = ?',
        Date.now() - 5_000,
        pA.participantId,
      );
    });

    expect(
      (await sendHostCommand(matchId, headers, { commandId: 'c_pause', command: 'PAUSE_MATCH' }))
        .status,
    ).toBe(200);

    // Shift paused_at_ms and current_question_started_at_ms back 20s to simulate a 20s pause deterministically
    await runInDurableObject(roomStub, (_inst, state) => {
      const shiftedNow = Date.now();
      state.storage.sql.exec('UPDATE match_state SET paused_at_ms = ? WHERE id = 1', shiftedNow - 20_000);
      state.storage.sql.exec(
        'UPDATE participants SET current_question_started_at_ms = ? WHERE participant_id = ?',
        shiftedNow - 25_000,
        pA.participantId,
      );
    });

    expect(
      (await sendHostCommand(matchId, headers, { commandId: 'c_resume', command: 'RESUME_MATCH' }))
        .status,
    ).toBe(200);

    const q0Idx = Number(q0.questionId.slice(-1)) - 1;
    wsA.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_pause_ans',
        matchId,
        type: 'player.answer',
        questionId: q0.questionId,
        selectedOptionId: q0Idx % 2 === 0 ? 'a' : 'b',
        idempotencyKey: 'idem_pause_ans',
      }),
    );
    const ackAfterPause = await wsA.nextMessage(
      (m) => m.type === 'answer.accepted' && m.idempotencyKey === 'idem_pause_ans',
    );
    // Elapsed active time should be ~5s, NOT 25s
    expect(ackAfterPause.answerDurationMs).toBeGreaterThanOrEqual(4_500);
    expect(ackAfterPause.answerDurationMs).toBeLessThan(10_000);

    // Interrupt & Recover preserves step index 1 and shifts question start for paused interval
    expect(
      (
        await sendHostCommand(matchId, headers, {
          commandId: 'c_int',
          command: 'INTERRUPT_MATCH',
          reason: 'NETWORK_GLITCH',
        })
      ).status,
    ).toBe(200);

    await runInDurableObject(roomStub, (_inst, state) => {
      const shiftedNow = Date.now();
      state.storage.sql.exec('UPDATE match_state SET paused_at_ms = ? WHERE id = 1', shiftedNow - 15_000);
      state.storage.sql.exec(
        'UPDATE participants SET current_question_started_at_ms = ? WHERE participant_id = ?',
        shiftedNow - 17_000,
        pA.participantId,
      );
    });

    expect(
      (
        await sendHostCommand(matchId, headers, {
          commandId: 'c_rec',
          command: 'RECOVER_MATCH',
          recoveryAction: 'RESUME_ROUND',
        })
      ).status,
    ).toBe(200);

    const q1 = ackAfterPause.nextQuestion;
    const q1Idx = Number(q1.questionId.slice(-1)) - 1;
    wsA.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_rec_ans',
        matchId,
        type: 'player.answer',
        questionId: q1.questionId,
        selectedOptionId: q1Idx % 2 === 0 ? 'a' : 'b',
        idempotencyKey: 'idem_rec_ans',
      }),
    );
    const ackAfterRecover = await wsA.nextMessage(
      (m) => m.type === 'answer.accepted' && m.idempotencyKey === 'idem_rec_ans',
    );
    // Allow local Durable Object/WebSocket scheduling overhead while ensuring the
    // 15-second interrupted interval was excluded from active answer duration.
    expect(ackAfterRecover.answerDurationMs).toBeLessThan(10_000);
    expect(ackAfterRecover.nextQuestion?.questionId).toBeDefined();
  });
});
