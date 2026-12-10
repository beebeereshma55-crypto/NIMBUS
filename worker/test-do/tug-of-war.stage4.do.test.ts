import {
  env,
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ArchiveMatchInput } from '../src/archive/types';
import { signAdminToken } from '../src/auth/admin-auth';
import type { GameRoom } from '../src/durable-objects/game-room';
import { WS_PROTOCOL_VERSION } from '../src/protocol/ws-protocol';

const activeSockets: WebSocket[] = [];

async function adminHeaders(adminId = 'admin_tug_s4'): Promise<HeadersInit> {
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

function makeTugQuestions(count = 3, timeLimitSec = 60, basePoints = 100) {
  return Array.from({ length: count }, (_, idx) => ({
    questionId: `tq4_${String(idx + 1).padStart(4, '0')}`,
    orderIndex: idx,
    prompt: `Tug Stage4 Q ${idx + 1}`,
    options: [
      { optionId: 'a', label: 'Choice A' },
      { optionId: 'b', label: 'Choice B' },
    ],
    correctOptionId: idx % 2 === 0 ? 'a' : 'b',
    explanation: `Explanation ${idx + 1}`,
    timeLimitSec,
    basePoints,
  }));
}

async function createTugMatch(params: {
  requestId: string;
  questionCount?: number;
  timeLimitSec?: number;
  basePoints?: number;
  config?: Record<string, unknown>;
}) {
  const headers = await adminHeaders();
  const res = await SELF.fetch('http://localhost/api/matches', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      requestId: params.requestId,
      title: 'Tug Stage 4 Test',
      gameType: 'TUG_OF_WAR',
      mode: 'COMPETITION',
      resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
      questions: makeTugQuestions(
        params.questionCount ?? 3,
        params.timeLimitSec ?? 60,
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
  teamId: 'A' | 'B',
) {
  return SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName, studentId, teamId }),
  });
}

async function openWsClient(matchId: string) {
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

  return { ws, messages, nextMessage };
}

async function connectWsAuth(
  matchId: string,
  credentials: { sessionToken?: string; reconnectToken?: string },
) {
  const client = await openWsClient(matchId);
  client.ws.send(
    JSON.stringify({
      protocolVersion: WS_PROTOCOL_VERSION,
      messageId: `msg_auth_${Math.random().toString(36).slice(2, 10)}`,
      matchId,
      type: 'auth.hello',
      ...credentials,
    }),
  );
  const validated = await client.nextMessage((m) => m.type === 'auth.validated');
  const snapshot = await client.nextMessage((m) => m.type === 'reconnect.snapshot');
  return { ...client, validated, snapshot };
}

function correctOptForQuestion(questionId: string): 'a' | 'b' {
  const idx = Number(questionId.slice(-1)) - 1;
  return idx % 2 === 0 ? 'a' : 'b';
}

describe('Phase 5 Stage 4 — Tug of War Recovery & Archive Verification', () => {
  beforeEach(async () => {
    while (activeSockets.length > 0) {
      const sock = activeSockets.pop();
      try {
        sock?.close(1000, 'Test cleanup');
      } catch {
        // Ignore already closed sockets.
      }
    }
    await reset();
  });

  it('persists disconnect timestamp, restores team/order/progress within grace without losing or duplicating answers, and enforces configured expiry', async () => {
    // Part A: Disconnect -> timestamp persisted -> reconnect within grace restores state cleanly
    const { res, headers } = await createTugMatch({
      requestId: 'req_s4_grace_ok',
      questionCount: 4,
      basePoints: 100,
    });
    expect(res.status).toBe(201);
    const { match } = (await res.json()) as { match: { matchId: string } };
    const matchId = match.matchId;

    await sendHostCommand(matchId, headers, { commandId: 'c_open', command: 'OPEN_LOBBY' });
    const pA = (await (await joinPlayer(matchId, 'Grace A', '2400101', 'A')).json()) as {
      participantId: string;
      sessionToken: string;
      reconnectToken: string;
    };
    await joinPlayer(matchId, 'Grace B', '2400102', 'B');

    const roomStub = (
      env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }
    ).GAME_ROOM.getByName(matchId);

    const wsA = await connectWsAuth(matchId, { sessionToken: pA.sessionToken });
    const initialReconnectToken = wsA.validated.reconnectToken as string;
    await sendHostCommand(matchId, headers, { commandId: 'c_start', command: 'START_MATCH' });

    const q0 = (await wsA.nextMessage((m) => m.type === 'question.delivered')).question;
    wsA.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_grace_q0',
        matchId,
        type: 'player.answer',
        questionId: q0.questionId,
        selectedOptionId: correctOptForQuestion(q0.questionId),
        idempotencyKey: 'idem_grace_q0',
      }),
    );
    const ack0 = await wsA.nextMessage((m) => m.type === 'answer.accepted');
    const expectedNextQId = ack0.nextQuestion.questionId as string;

    const orderBefore = await runInDurableObject(roomStub, (_inst, state) => {
      return state.storage.sql
        .exec<{ question_order_json: string }>(
          'SELECT question_order_json FROM participants WHERE participant_id = ?',
          pA.participantId,
        )
        .one().question_order_json;
    });

    // Simulate network drop -> disconnected_at_ms persisted
    wsA.ws.close(1000, 'Network drop');
    await new Promise((r) => setTimeout(r, 30));

    const disconnectedRow = await runInDurableObject(roomStub, (_inst, state) => {
      return state.storage.sql
        .exec<{ disconnected_at_ms: number | null }>(
          'SELECT disconnected_at_ms FROM participants WHERE participant_id = ?',
          pA.participantId,
        )
        .one();
    });
    expect(disconnectedRow.disconnected_at_ms).toBeTypeOf('number');
    expect(disconnectedRow.disconnected_at_ms!).toBeGreaterThan(0);

    // Reconnect within grace -> same team, exact same shuffled order & next question, no lost/duplicate score
    const httpReconn = await SELF.fetch(`http://localhost/api/matches/${matchId}/reconnect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reconnectToken: initialReconnectToken }),
    });
    expect(httpReconn.status).toBe(200);
    const httpReconnJson = (await httpReconn.json()) as {
      reconnectToken: string;
      snapshot: {
        myParticipant: { teamId: string } | null;
        currentQuestion: { questionId: string } | null;
      };
    };
    expect(httpReconnJson.snapshot.myParticipant?.teamId).toBe('A');
    expect(httpReconnJson.snapshot.currentQuestion?.questionId).toBe(expectedNextQId);

    const wsAReconn = await connectWsAuth(matchId, { reconnectToken: httpReconnJson.reconnectToken });
    expect(wsAReconn.snapshot.myParticipant?.teamId).toBe('A');
    expect(wsAReconn.snapshot.currentQuestion?.questionId).toBe(expectedNextQId);

    // Replay Q0 idempotencyKey -> duplicate: true, score stays 100_000 (no double score)
    wsAReconn.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_grace_q0_replay',
        matchId,
        type: 'player.answer',
        questionId: q0.questionId,
        selectedOptionId: correctOptForQuestion(q0.questionId),
        idempotencyKey: 'idem_grace_q0',
      }),
    );
    const dupReplay = await wsAReconn.nextMessage(
      (m) => m.type === 'answer.accepted' && m.duplicate === true,
    );
    expect(dupReplay.nextQuestion?.questionId).toBe(expectedNextQId);

    const afterReconnDb = await runInDurableObject(roomStub, (_inst, state) => {
      return state.storage.sql
        .exec<{
          team_id: string;
          question_order_json: string;
          current_step_index: number;
          score_milli: number;
          disconnected_at_ms: number | null;
        }>(
          'SELECT team_id, question_order_json, current_step_index, score_milli, disconnected_at_ms FROM participants WHERE participant_id = ?',
          pA.participantId,
        )
        .one();
    });
    expect(afterReconnDb.team_id).toBe('A');
    expect(afterReconnDb.question_order_json).toBe(orderBefore);
    expect(afterReconnDb.current_step_index).toBe(1);
    expect(afterReconnDb.score_milli).toBe(100_000);
    expect(afterReconnDb.disconnected_at_ms).toBeNull();

    wsAReconn.ws.close(1000, 'cleanup');

    // Part B: Expiry past configured reconnectTokenTtlMs enforces configured rejection
    await reset();
    const { res: resExp, headers: hExp } = await createTugMatch({
      requestId: 'req_s4_grace_expired',
      questionCount: 2,
      config: { reconnectTokenTtlMs: 100 },
    });
    expect(resExp.status).toBe(201);
    const { match: matchExp } = (await resExp.json()) as { match: { matchId: string } };
    await sendHostCommand(matchExp.matchId, hExp, { commandId: 'c_open_e', command: 'OPEN_LOBBY' });
    const pExp = (await (await joinPlayer(matchExp.matchId, 'Exp A', '2400109', 'A')).json()) as {
      participantId: string;
      reconnectToken: string;
    };
    await new Promise((r) => setTimeout(r, 150));

    const httpExp = await SELF.fetch(`http://localhost/api/matches/${matchExp.matchId}/reconnect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reconnectToken: pExp.reconnectToken }),
    });
    expect(httpExp.status).toBe(401);

    const wsExp = await openWsClient(matchExp.matchId);
    wsExp.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'msg_exp_reconn',
        matchId: matchExp.matchId,
        type: 'auth.hello',
        reconnectToken: pExp.reconnectToken,
      }),
    );
    const wsExpErr = await wsExp.nextMessage((m) => m.type === 'error');
    expect(wsExpErr.code).toBe('SESSION_EXPIRED');
  });

  it('recovers full Tug of War state from SQLite after Durable Object eviction and WebSocket hibernation', async () => {
    const { res, headers } = await createTugMatch({
      requestId: 'req_s4_evict_01',
      questionCount: 4,
      basePoints: 100,
    });
    expect(res.status).toBe(201);
    const { match } = (await res.json()) as { match: { matchId: string } };
    const matchId = match.matchId;

    await sendHostCommand(matchId, headers, { commandId: 'c_open', command: 'OPEN_LOBBY' });
    const pA = (await (await joinPlayer(matchId, 'Evict A', '2400201', 'A')).json()) as {
      participantId: string;
      sessionToken: string;
    };
    const pB = (await (await joinPlayer(matchId, 'Evict B', '2400202', 'B')).json()) as {
      participantId: string;
      sessionToken: string;
    };
    const hostSess = (await (
      await SELF.fetch(`http://localhost/api/matches/${matchId}/host-session`, {
        method: 'POST',
        headers,
      })
    ).json()) as { sessionToken: string };

    const wsA = await connectWsAuth(matchId, { sessionToken: pA.sessionToken });
    const wsB = await connectWsAuth(matchId, { sessionToken: pB.sessionToken });
    const wsHost = await connectWsAuth(matchId, { sessionToken: hostSess.sessionToken });

    await sendHostCommand(matchId, headers, { commandId: 'c_start', command: 'START_MATCH' });
    const aQ0 = (await wsA.nextMessage((m) => m.type === 'question.delivered')).question;
    const bQ0 = (await wsB.nextMessage((m) => m.type === 'question.delivered')).question;

    // A1 answers Q0 correctly (+100_000), B1 answers Q0 wrongly (0)
    wsA.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_ev_a0',
        matchId,
        type: 'player.answer',
        questionId: aQ0.questionId,
        selectedOptionId: correctOptForQuestion(aQ0.questionId),
        idempotencyKey: 'idem_ev_a0',
      }),
    );
    const aAck0 = await wsA.nextMessage((m) => m.type === 'answer.accepted');
    const aQ1 = aAck0.nextQuestion;

    wsB.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_ev_b0',
        matchId,
        type: 'player.answer',
        questionId: bQ0.questionId,
        selectedOptionId: correctOptForQuestion(bQ0.questionId) === 'a' ? 'b' : 'a',
        idempotencyKey: 'idem_ev_b0',
      }),
    );
    await wsB.nextMessage((m) => m.type === 'answer.accepted');

    const roomStub = (
      env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }
    ).GAME_ROOM.getByName(matchId);

    const preEvictOrderA = await runInDurableObject(roomStub, (_inst, state) => {
      return state.storage.sql
        .exec<{ question_order_json: string }>(
          'SELECT question_order_json FROM participants WHERE participant_id = ?',
          pA.participantId,
        )
        .one().question_order_json;
    });

    // Evict Durable Object from memory while keeping WebSockets hibernated
    await evictDurableObject(roomStub, { webSockets: 'hibernate' });

    // Wake DO cleanly via hibernated WebSocket message for A1's second question
    wsA.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_ev_a1',
        matchId,
        type: 'player.answer',
        questionId: aQ1.questionId,
        selectedOptionId: correctOptForQuestion(aQ1.questionId),
        idempotencyKey: 'idem_ev_a1',
      }),
    );
    const aAck1 = await wsA.nextMessage(
      (m) => m.type === 'answer.accepted' && m.idempotencyKey === 'idem_ev_a1',
    );
    expect(aAck1.duplicate).toBe(false);

    // Replay pre-eviction idempotencyKey -> idempotent replay from persisted SQLite without double-scoring
    wsA.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_ev_a0_dup',
        matchId,
        type: 'player.answer',
        questionId: aQ0.questionId,
        selectedOptionId: correctOptForQuestion(aQ0.questionId),
        idempotencyKey: 'idem_ev_a0',
      }),
    );
    const aDup0 = await wsA.nextMessage(
      (m) => m.type === 'answer.accepted' && m.idempotencyKey === 'idem_ev_a0' && m.duplicate === true,
    );
    expect(aDup0.duplicate).toBe(true);

    // Verify full persisted state and live host snapshot after eviction reconstruction
    const snapAfterEvict = await roomStub.getEngineSnapshot();
    expect(snapAfterEvict.tugState?.teams.A.totalScoreMilli).toBe(200_000);
    expect(snapAfterEvict.tugState?.teams.A.stepsCompleted).toBe(2);
    expect(snapAfterEvict.tugState?.teams.B.totalScoreMilli).toBe(0);
    expect(snapAfterEvict.tugState?.teams.B.stepsCompleted).toBe(1);
    expect(snapAfterEvict.tugState?.ropePosition).toBeGreaterThan(0);

    const dbAfterEvict = await runInDurableObject(roomStub, (_inst, state) => {
      const pRow = state.storage.sql
        .exec<{ team_id: string; question_order_json: string; current_step_index: number }>(
          'SELECT team_id, question_order_json, current_step_index FROM participants WHERE participant_id = ?',
          pA.participantId,
        )
        .one();
      const ansCount = state.storage.sql
        .exec<{ cnt: number }>(
          'SELECT COUNT(*) AS cnt FROM accepted_answers WHERE participant_id = ?',
          pA.participantId,
        )
        .one().cnt;
      return { pRow, ansCount };
    });
    expect(dbAfterEvict.pRow.team_id).toBe('A');
    expect(dbAfterEvict.pRow.question_order_json).toBe(preEvictOrderA);
    expect(dbAfterEvict.pRow.current_step_index).toBe(2);
    expect(dbAfterEvict.ansCount).toBe(2);

    wsHost.ws.close(1000, 'cleanup');
    wsA.ws.close(1000, 'cleanup');
    wsB.ws.close(1000, 'cleanup');
  });

  it('verifies archive lower-time tie-break, exact tie, and bounded outbox retry behavior without DynamoDB', async () => {
    // Part A: Lower aggregate answer-time tie-break (Team A and B equal scores -> rope = 0, lower time wins) + bounded outbox retries
    const { res, headers } = await createTugMatch({
      requestId: 'req_s4_archive_tiebreak',
      questionCount: 2,
      basePoints: 100,
      config: { maxArchiveAttempts: 3 },
    });
    expect(res.status).toBe(201);
    const { match } = (await res.json()) as { match: { matchId: string } };
    const matchId = match.matchId;

    await sendHostCommand(matchId, headers, { commandId: 'c_open', command: 'OPEN_LOBBY' });
    const pA = (await (await joinPlayer(matchId, 'TieA', '2400301', 'A')).json()) as {
      participantId: string;
      sessionToken: string;
    };
    const pB = (await (await joinPlayer(matchId, 'TieB', '2400302', 'B')).json()) as {
      participantId: string;
      sessionToken: string;
    };

    const wsA = await connectWsAuth(matchId, { sessionToken: pA.sessionToken });
    const wsB = await connectWsAuth(matchId, { sessionToken: pB.sessionToken });
    await sendHostCommand(matchId, headers, { commandId: 'c_start', command: 'START_MATCH' });

    const qA = (await wsA.nextMessage((m) => m.type === 'question.delivered')).question;
    const qB = (await wsB.nextMessage((m) => m.type === 'question.delivered')).question;

    const roomStub = (
      env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }
    ).GAME_ROOM.getByName(matchId);

    // Give Team A slower question start (+5_000ms) while Team B answers fast (~0-500ms)
    await runInDurableObject(roomStub, (_inst, state) => {
      state.storage.sql.exec(
        'UPDATE participants SET current_question_started_at_ms = ? WHERE participant_id = ?',
        Date.now() - 5_000,
        pA.participantId,
      );
    });

    wsA.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_tb_a0',
        matchId,
        type: 'player.answer',
        questionId: qA.questionId,
        selectedOptionId: correctOptForQuestion(qA.questionId),
        idempotencyKey: 'idem_tb_a0',
      }),
    );
    await wsA.nextMessage((m) => m.type === 'answer.accepted');

    wsB.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_tb_b0',
        matchId,
        type: 'player.answer',
        questionId: qB.questionId,
        selectedOptionId: correctOptForQuestion(qB.questionId),
        idempotencyKey: 'idem_tb_b0',
      }),
    );
    await wsB.nextMessage((m) => m.type === 'answer.accepted');

    expect(
      (await sendHostCommand(matchId, headers, { commandId: 'c_end', command: 'END_MATCH' })).status,
    ).toBe(200);

    // Exercise outbox retry path without DynamoDB up to maxArchiveAttempts (3) -> PERMANENT_FAILURE
    let outbox = await roomStub.getArchiveOutboxStatus();
    expect(outbox).not.toBeNull();
    if (outbox!.attempts === 0) {
      await runDurableObjectAlarm(roomStub);
      outbox = await roomStub.getArchiveOutboxStatus();
    }
    expect(['RETRY_PENDING', 'PERMANENT_FAILURE']).toContain(outbox!.status);
    expect(outbox!.last_error_code).toBe('AWS_CREDENTIALS_NOT_CONFIGURED');

    while (outbox!.attempts < 3) {
      await runInDurableObject(roomStub, (_inst, state) => {
        state.storage.sql.exec('UPDATE archive_outbox SET next_retry_at_ms = ? WHERE id = 1', Date.now() - 10);
      });
      await runDurableObjectAlarm(roomStub);
      outbox = await roomStub.getArchiveOutboxStatus();
    }
    expect(outbox!.status).toBe('PERMANENT_FAILURE');
    expect(outbox!.attempts).toBe(3);

    const payloadTb = JSON.parse(outbox!.archive_payload_json) as ArchiveMatchInput;
    expect(payloadTb.summary.tugOfWarOutcome).toEqual({
      teams: {
        A: expect.objectContaining({
          teamId: 'A',
          scoreMilli: 100_000,
        }),
        B: expect.objectContaining({
          teamId: 'B',
          scoreMilli: 100_000,
        }),
      },
      winnerTeamId: 'B',
      tieBreakOutcome: 'LOWER_AGGREGATE_TIME',
      ropeFinalPosition: 0,
    });
    expect(payloadTb.summary.tugOfWarOutcome!.teams.B.totalAnswerTimeMs).toBeLessThan(
      payloadTb.summary.tugOfWarOutcome!.teams.A.totalAnswerTimeMs,
    );
    // Failed DynamoDB archive never erases durable completed match state
    expect((await roomStub.getEngineSnapshot()).status).toBe('COMPLETED');

    wsA.ws.close(1000, 'cleanup');
    wsB.ws.close(1000, 'cleanup');

    // Part B: Exact tie (equal scoreMilli and equal aggregate answer time -> winnerTeamId='TIE', EXACT_TIE, ropeFinalPosition=0)
    await reset();
    const { res: resTie, headers: hTie } = await createTugMatch({
      requestId: 'req_s4_archive_exact_tie',
      questionCount: 2,
      basePoints: 100,
    });
    expect(resTie.status).toBe(201);
    const { match: matchTie } = (await resTie.json()) as { match: { matchId: string } };

    await sendHostCommand(matchTie.matchId, hTie, { commandId: 'c_open_t', command: 'OPEN_LOBBY' });
    await joinPlayer(matchTie.matchId, 'ExactA', '2400401', 'A');
    await joinPlayer(matchTie.matchId, 'ExactB', '2400402', 'B');
    await sendHostCommand(matchTie.matchId, hTie, { commandId: 'c_start_t', command: 'START_MATCH' });
    await sendHostCommand(matchTie.matchId, hTie, { commandId: 'c_end_t', command: 'END_MATCH' });

    const tieStub = (
      env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }
    ).GAME_ROOM.getByName(matchTie.matchId);
    const tieOutbox = await tieStub.getArchiveOutboxStatus();
    const tiePayload = JSON.parse(tieOutbox!.archive_payload_json) as ArchiveMatchInput;
    expect(tiePayload.summary.tugOfWarOutcome).toEqual({
      teams: {
        A: expect.objectContaining({ teamId: 'A', scoreMilli: 0, totalAnswerTimeMs: 0 }),
        B: expect.objectContaining({ teamId: 'B', scoreMilli: 0, totalAnswerTimeMs: 0 }),
      },
      winnerTeamId: 'TIE',
      tieBreakOutcome: 'EXACT_TIE',
      ropeFinalPosition: 0,
    });
  });
});
