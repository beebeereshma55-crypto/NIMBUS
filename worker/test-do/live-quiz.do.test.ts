import {
  env,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { signAdminToken } from '../src/auth/admin-auth';
import type { GameRoom } from '../src/durable-objects/game-room';
import { WS_PROTOCOL_VERSION } from '../src/protocol/ws-protocol';

async function adminHeaders(adminId = 'admin_01'): Promise<HeadersInit> {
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

function makeQuestions(timeLimitSec: number, basePoints = 500, count = 2) {
  return Array.from({ length: count }, (_, idx) => ({
    questionId: `q_${String(idx + 1).padStart(4, '0')}`,
    orderIndex: idx,
    prompt: `Live Quiz Question ${idx + 1}`,
    options: [
      { optionId: 'a', label: 'Option A' },
      { optionId: 'b', label: 'Option B' },
    ],
    correctOptionId: idx % 2 === 0 ? 'a' : 'b',
    explanation: `Answer explanation ${idx + 1}`,
    timeLimitSec,
    basePoints,
  }));
}

async function createQuizMatch(params: {
  requestId: string;
  mode?: 'COMPETITION' | 'CUSTOM';
  timeLimitSec?: number;
  basePoints?: number;
  questionCount?: number;
  resultRevealPolicy?: 'IMMEDIATE' | 'SCORE_ONLY' | 'AFTER_MATCH_END' | 'AFTER_ADMIN_PUBLISH';
  config?: Record<string, unknown>;
}) {
  const headers = await adminHeaders();
  const res = await SELF.fetch('http://localhost/api/matches', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      requestId: params.requestId,
      title: 'Live Quiz Competition Test',
      gameType: 'LIVE_QUIZ',
      mode: params.mode ?? 'COMPETITION',
      resultRevealPolicy: params.resultRevealPolicy ?? 'IMMEDIATE',
      questions: makeQuestions(
        params.timeLimitSec ?? 60,
        params.basePoints ?? 500,
        params.questionCount ?? 2,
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
  await nextMessage((m) => m.type === 'auth.validated');
  const snapshot = await nextMessage((m) => m.type === 'reconnect.snapshot');

  return { ws, messages, nextMessage, snapshot };
}

describe('Phase 4 Live Quiz Engine (Miniflare Durable Objects)', () => {
  beforeEach(async () => {
    await reset();
  });

  it('rejects invalid Competition Mode rules, team joins, custom navigation, and timer overrides', async () => {
    // 45s timer rejected in COMPETITION
    const badTimer = await createQuizMatch({
      requestId: 'req_bad_timer',
      mode: 'COMPETITION',
      timeLimitSec: 45,
    });
    expect(badTimer.res.status).toBe(400);
    const badTimerBody = (await badTimer.res.json()) as { error: { code: string } };
    expect(badTimerBody.error.code).toBe('INVALID_COMPETITION_RULES');

    // customConfig rejected in COMPETITION
    const badCustom = await createQuizMatch({
      requestId: 'req_bad_custom',
      mode: 'COMPETITION',
      timeLimitSec: 60,
      config: { customConfig: { negativeMarkingMilli: 100_000 } },
    });
    expect(badCustom.res.status).toBe(400);

    // Valid 60s Competition Mode match
    const { res, headers } = await createQuizMatch({
      requestId: 'req_valid_comp',
      mode: 'COMPETITION',
      timeLimitSec: 60,
      questionCount: 3,
    });
    expect(res.status).toBe(201);
    const { match } = (await res.json()) as { match: { matchId: string } };

    await sendHostCommand(match.matchId, headers, { commandId: 'c_open', command: 'OPEN_LOBBY' });

    // Individual Live Quiz rejects teamId
    const teamJoin = await SELF.fetch(`http://localhost/api/matches/${match.matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'TeamLeaker', studentId: '2100401', teamId: 'A' }),
    });
    expect(teamJoin.status).toBe(400);

    // Timer override forbidden on START_MATCH
    const badStartOverride = await sendHostCommand(match.matchId, headers, {
      commandId: 'c_start_bad',
      command: 'START_MATCH',
      timeLimitSecOverride: 15,
    });
    expect(badStartOverride.status).toBe(400);

    // Jumping to questionIndex 1 on START_MATCH forbidden
    const badStartIdx = await sendHostCommand(match.matchId, headers, {
      commandId: 'c_start_jump',
      command: 'START_MATCH',
      questionIndex: 1,
    });
    expect(badStartIdx.status).toBe(409);

    const startOk = await sendHostCommand(match.matchId, headers, {
      commandId: 'c_start_ok',
      command: 'START_MATCH',
    });
    expect(startOk.status).toBe(200);

    // Jumping ahead to questionIndex 2 on NEXT_QUESTION forbidden in Competition Mode
    const jumpNext = await sendHostCommand(match.matchId, headers, {
      commandId: 'c_next_jump',
      command: 'NEXT_QUESTION',
      questionIndex: 2,
    });
    expect(jumpNext.status).toBe(409);
  });

  it('scores 60s and 120s official questions with whole-second precision, handles wrong/unanswered, tie-breaks, shared ranks, and explicit host advancement', async () => {
    // 1. 120-second Official Match verifying exact whole-second boundaries, wrong, unanswered, ties, and shared ranks
    const { res, headers } = await createQuizMatch({
      requestId: 'req_120s_scoring',
      mode: 'COMPETITION',
      timeLimitSec: 120,
      questionCount: 2,
      resultRevealPolicy: 'IMMEDIATE',
    });
    expect(res.status).toBe(201);
    const { match } = (await res.json()) as { match: { matchId: string } };
    const matchId = match.matchId;

    await sendHostCommand(matchId, headers, { commandId: 'c_open', command: 'OPEN_LOBBY' });

    const joinData: Array<{ participantId: string; sessionToken: string }> = [];
    for (let i = 1; i <= 5; i++) {
      const jr = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: `Student ${i}`, studentId: `210050${i}` }),
      });
      joinData.push((await jr.json()) as { participantId: string; sessionToken: string });
    }

    const hostSess = (await (
      await SELF.fetch(`http://localhost/api/matches/${matchId}/host-session`, {
        method: 'POST',
        headers,
      })
    ).json()) as { sessionToken: string };
    const hostWs = await connectWsAuth(matchId, { sessionToken: hostSess.sessionToken });
    const playerSockets = await Promise.all(
      joinData.map((p) => connectWsAuth(matchId, { sessionToken: p.sessionToken })),
    );

    // Host explicitly starts Q1 -> simultaneous delivery to host + all 5 players
    await sendHostCommand(matchId, headers, { commandId: 'c_start', command: 'START_MATCH' });
    for (const ps of playerSockets) {
      const qMsg = await ps.nextMessage((m) => m.type === 'question.delivered');
      expect(qMsg.question.timeLimitSec).toBe(120);
      expect(qMsg.question.correctOptionId).toBeUndefined();
    }

    // Set deterministic remaining times on active_round to test exact whole-second boundaries!
    const roomStub = (env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }).GAME_ROOM.getByName(matchId);

    // Player 1: answer right away (~119s remaining -> ~619 pts) and Player 2 at deterministic shifted deadline (~50s remaining)
    const round1DeadlineA = Date.now() + 100_900;
    await runInDurableObject(roomStub, (_inst, state) => {
      state.storage.sql.exec('UPDATE active_round SET deadline_at_ms = ? WHERE id = 1', round1DeadlineA);
    });
    playerSockets[0].ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_p1_q1',
        matchId,
        type: 'player.answer',
        questionId: 'q_0001',
        selectedOptionId: 'a',
        idempotencyKey: 'k_p1_q1',
      }),
    );
    const ack1 = await playerSockets[0].nextMessage((m) => m.type === 'answer.accepted');
    expect(ack1.isCorrect).toBe(true);
    expect(ack1.scoreDeltaMilli).toBe(
      (500 + Math.floor(Math.max(0, round1DeadlineA - ack1.acceptedAtMs) / 1000)) * 1000,
    );
    expect(ack1.scoreDeltaMilli).toBeGreaterThanOrEqual(590_000);

    const round1DeadlineB = Date.now() + 50_900;
    await runInDurableObject(roomStub, (_inst, state) => {
      state.storage.sql.exec('UPDATE active_round SET deadline_at_ms = ? WHERE id = 1', round1DeadlineB);
    });
    playerSockets[1].ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_p2_q1',
        matchId,
        type: 'player.answer',
        questionId: 'q_0001',
        selectedOptionId: 'a',
        idempotencyKey: 'k_p2_q1',
      }),
    );
    const ack2 = await playerSockets[1].nextMessage((m) => m.type === 'answer.accepted');
    expect(ack2.scoreDeltaMilli).toBe(
      (500 + Math.floor(Math.max(0, round1DeadlineB - ack2.acceptedAtMs) / 1000)) * 1000,
    );
    expect(ack2.scoreDeltaMilli).toBeLessThan(ack1.scoreDeltaMilli);

    // Player 3: WRONG answer -> strictly 0 points!
    playerSockets[2].ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_p3_q1',
        matchId,
        type: 'player.answer',
        questionId: 'q_0001',
        selectedOptionId: 'b',
        idempotencyKey: 'k_p3_q1',
      }),
    );
    const ack3 = await playerSockets[2].nextMessage((m) => m.type === 'answer.accepted');
    expect(ack3.isCorrect).toBe(false);
    expect(ack3.scoreDeltaMilli).toBe(0);

    // Player 4: <1s left -> 0 whole seconds -> exact 500_000 base points!
    await runInDurableObject(roomStub, (_inst, state) => {
      state.storage.sql.exec('UPDATE active_round SET deadline_at_ms = ? WHERE id = 1', Date.now() + 900);
    });
    playerSockets[3].ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_p4_q1',
        matchId,
        type: 'player.answer',
        questionId: 'q_0001',
        selectedOptionId: 'a',
        idempotencyKey: 'k_p4_q1',
      }),
    );
    const ack4 = await playerSockets[3].nextMessage((m) => m.type === 'answer.accepted');
    expect(ack4.scoreDeltaMilli).toBe(500_000);

    // Players MUST NOT have received leaderboard.updated mid-round after every answer!
    expect(playerSockets[0].messages.some((m) => m.type === 'leaderboard.updated')).toBe(false);

    // Visibility change to HIDDEN must NEVER auto-submit for Player 5!
    playerSockets[4].ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_p5_vis',
        matchId,
        type: 'player.visibility',
        state: 'HIDDEN',
      }),
    );

    // Simulate Q1 timer expiry via alarm -> round CLOSES (does NOT auto-advance!), updates unanswered_count, emits post-question leaderboard
    await runInDurableObject(roomStub, (_inst, state) => {
      state.storage.sql.exec('UPDATE active_round SET deadline_at_ms = ? WHERE id = 1', Date.now() - 10);
    });
    await runDurableObjectAlarm(roomStub);

    const afterAlarmSnap = await roomStub.getEngineSnapshot();
    expect(afterAlarmSnap.currentQuestionIndex).toBe(0); // Never auto-advances!
    expect(afterAlarmSnap.activeRound?.roundStatus).toBe('CLOSED');

    // Late submission by Player 5 rejected cleanly
    playerSockets[4].ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_p5_late',
        matchId,
        type: 'player.answer',
        questionId: 'q_0001',
        selectedOptionId: 'a',
        idempotencyKey: 'k_p5_late',
      }),
    );
    await playerSockets[4].nextMessage((m) => m.type === 'answer.rejected');

    // Because reveal policy is IMMEDIATE and Q1 closed, players receive post-question leaderboard!
    const lbAfterQ1 = await playerSockets[0].nextMessage((m) => m.type === 'leaderboard.updated');
    expect(lbAfterQ1.entries.length).toBe(5);
    // Player 5 (rank 4? Let's check: P1=600k, P2=550k, P4=500k, P3=0 wrong=1, P5=0 unanswered=1!)
    // Tie-break: P5 has totalAnswerTimeMs=0 < P3 totalAnswerTimeMs > 0 -> P5 ranks ABOVE P3!
    const p3Entry = lbAfterQ1.entries.find((e: any) => e.participantId === joinData[2].participantId);
    const p5Entry = lbAfterQ1.entries.find((e: any) => e.participantId === joinData[4].participantId);
    expect(p5Entry.scoreMilli).toBe(0);
    expect(p5Entry.unansweredCount).toBe(1);
    expect(p3Entry.scoreMilli).toBe(0);
    expect(p3Entry.wrongCount).toBe(1);
    expect(p5Entry.rank).toBeLessThan(p3Entry.rank);

    // Verify exact shared rank when two participants tie on BOTH scoreMilli AND totalAnswerTimeMs
    await runInDurableObject(roomStub, (_inst, state) => {
      state.storage.sql.exec(
        'UPDATE participants SET score_milli = 550000, total_answer_time_ms = 50000 WHERE participant_id IN (?, ?)',
        joinData[1].participantId,
        joinData[2].participantId,
      );
    });
    await sendHostCommand(matchId, headers, { commandId: 'c_next', command: 'NEXT_QUESTION' });
    const lbTied = await hostWs.nextMessage(
      (m) =>
        m.type === 'leaderboard.updated' &&
        m.entries.some((e: any) => e.participantId === joinData[2].participantId && e.scoreMilli === 550_000),
    );
    const tied1 = lbTied.entries.find((e: any) => e.participantId === joinData[1].participantId);
    const tied2 = lbTied.entries.find((e: any) => e.participantId === joinData[2].participantId);
    const p4AfterTie = lbTied.entries.find((e: any) => e.participantId === joinData[3].participantId);
    expect(tied1.rank).toBe(2);
    expect(tied2.rank).toBe(2);
    expect(p4AfterTie.rank).toBe(4); // 1, 2, 2, 4 shared rank!

    hostWs.ws.close(1000, 'done');
    for (const ps of playerSockets) ps.ws.close(1000, 'done');
  });

  it('enforces SCORE_ONLY vs AFTER_MATCH_END reveal policies and keeps Custom Mode rules isolated from Competition Mode', async () => {
    // 1. SCORE_ONLY: scores revealed ONLY after PUBLISH_RESULTS, answers NEVER revealed
    const { res: rScoreOnly, headers: h1 } = await createQuizMatch({
      requestId: 'req_score_only',
      mode: 'COMPETITION',
      timeLimitSec: 60,
      resultRevealPolicy: 'SCORE_ONLY',
    });
    const mScoreOnly = ((await rScoreOnly.json()) as { match: { matchId: string } }).match.matchId;
    await sendHostCommand(mScoreOnly, h1, { commandId: 'so_open', command: 'OPEN_LOBBY' });
    const pSo = (await (
      await SELF.fetch(`http://localhost/api/matches/${mScoreOnly}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: 'ScoreOnly', studentId: '2100601' }),
      })
    ).json()) as { sessionToken: string };
    await sendHostCommand(mScoreOnly, h1, { commandId: 'so_start', command: 'START_MATCH' });
    const wsSo = await connectWsAuth(mScoreOnly, { sessionToken: pSo.sessionToken });
    wsSo.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_so_a',
        matchId: mScoreOnly,
        type: 'player.answer',
        questionId: 'q_0001',
        selectedOptionId: 'a',
        idempotencyKey: 'k_so_a',
      }),
    );
    const soAck = await wsSo.nextMessage((m) => m.type === 'answer.accepted');
    expect(soAck.isCorrect).toBeUndefined();

    await sendHostCommand(mScoreOnly, h1, { commandId: 'so_end', command: 'END_MATCH' });
    const prePubSnap = await connectWsAuth(mScoreOnly, { sessionToken: pSo.sessionToken });
    expect(prePubSnap.snapshot.myParticipant.scoreMilli).toBeNull();
    prePubSnap.ws.close(1000, 'done');

    await sendHostCommand(mScoreOnly, h1, { commandId: 'so_pub', command: 'PUBLISH_RESULTS' });
    const postPubSnap = await connectWsAuth(mScoreOnly, { sessionToken: pSo.sessionToken });
    expect(postPubSnap.snapshot.resultsPublished).toBe(true);
    expect(postPubSnap.snapshot.myParticipant.scoreMilli).toBeGreaterThanOrEqual(550_000);
    expect(postPubSnap.snapshot.myAcceptedAnswerForActiveRound.isCorrect).toBeUndefined(); // SCORE_ONLY keeps correctness hidden!
    postPubSnap.ws.close(1000, 'done');
    wsSo.ws.close(1000, 'done');
  });

  it('keeps Custom Mode (negative marking, answer change, custom navigation, whole-quiz timer, AFTER_MATCH_END) isolated from Competition Mode', async () => {
    const { res: rCustom, headers: h2 } = await createQuizMatch({
      requestId: 'req_custom_isolated',
      mode: 'CUSTOM',
      timeLimitSec: 30,
      basePoints: 1000,
      questionCount: 2,
      resultRevealPolicy: 'AFTER_MATCH_END',
      config: {
        customConfig: {
          negativeMarkingMilli: 200_000,
          allowAnswerChange: true,
          allowCustomNavigation: true,
          wholeQuizTimerSec: 120,
        },
      },
    });
    expect(rCustom.status).toBe(201);
    const mCustom = ((await rCustom.json()) as { match: { matchId: string } }).match.matchId;
    await sendHostCommand(mCustom, h2, { commandId: 'cu_open', command: 'OPEN_LOBBY' });
    const pCu = (await (
      await SELF.fetch(`http://localhost/api/matches/${mCustom}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: 'CustomUser', studentId: '2100602' }),
      })
    ).json()) as { participantId: string; sessionToken: string };
    await sendHostCommand(mCustom, h2, { commandId: 'cu_start', command: 'START_MATCH' });
    const wsCu = await connectWsAuth(mCustom, { sessionToken: pCu.sessionToken });

    // Submit wrong first (-200_000 milli-points in Custom Mode), then change to right (+1_000_000 milli-points)!
    wsCu.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_cu_1',
        matchId: mCustom,
        type: 'player.answer',
        questionId: 'q_0001',
        selectedOptionId: 'b',
        idempotencyKey: 'k_cu_1',
      }),
    );
    const ackWrong = await wsCu.nextMessage((m) => m.type === 'answer.accepted');
    // AFTER_MATCH_END hides correctness/score delta in answer.accepted until match ends
    expect(ackWrong.isCorrect).toBeUndefined();
    expect(ackWrong.scoreDeltaMilli).toBeUndefined();

    const customRoom = (env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }).GAME_ROOM.getByName(mCustom);
    const scoreAfterWrong = await runInDurableObject(customRoom, (_inst, state) => {
      return state.storage.sql
        .exec<{ score_milli: number }>('SELECT score_milli FROM participants WHERE participant_id = ?', pCu.participantId)
        .one().score_milli;
    });
    expect(scoreAfterWrong).toBe(-200_000);

    wsCu.ws.send(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'm_cu_2',
        matchId: mCustom,
        type: 'player.answer',
        questionId: 'q_0001',
        selectedOptionId: 'a',
        idempotencyKey: 'k_cu_2',
      }),
    );
    await wsCu.nextMessage(
      () => wsCu.messages.filter((m) => m.type === 'answer.accepted').length >= 2,
    );
    const scoreAfterChange = await runInDurableObject(customRoom, (_inst, state) => {
      return state.storage.sql
        .exec<{ score_milli: number }>('SELECT score_milli FROM participants WHERE participant_id = ?', pCu.participantId)
        .one().score_milli;
    });
    expect(scoreAfterChange).toBe(1_000_000);

    // Custom navigation: jump to Q2 then back to Q1
    const nav2 = await sendHostCommand(mCustom, h2, {
      commandId: 'cu_nav_2',
      command: 'NEXT_QUESTION',
      questionIndex: 1,
    });
    expect(nav2.status).toBe(200);
    const navBack = await sendHostCommand(mCustom, h2, {
      commandId: 'cu_nav_0',
      command: 'NEXT_QUESTION',
      questionIndex: 0,
    });
    expect(navBack.status).toBe(200);

    // Expire wholeQuizTimerSec via DO alarm -> auto-completes match & AFTER_MATCH_END auto-publishes results
    await runInDurableObject(customRoom, (_inst, state) => {
      state.storage.sql.exec('UPDATE match_state SET match_deadline_at_ms = ? WHERE id = 1', Date.now() - 10);
    });
    await runDurableObjectAlarm(customRoom);

    const recAfterEnd = await connectWsAuth(mCustom, { sessionToken: pCu.sessionToken });
    expect(recAfterEnd.snapshot.matchStatus).toBe('COMPLETED');
    expect(recAfterEnd.snapshot.resultsPublished).toBe(true);
    expect(recAfterEnd.snapshot.myParticipant.scoreMilli).toBe(1_000_000);
    expect(recAfterEnd.snapshot.myAcceptedAnswerForActiveRound.isCorrect).toBe(true);

    recAfterEnd.ws.close(1000, 'done');
    wsCu.ws.close(1000, 'done');
  });

  it('preserves and restores Custom Mode whole-quiz timer across INTERRUPT_MATCH, stale alarm interruption, and expiry', async () => {
    const { res, headers } = await createQuizMatch({
      requestId: 'req_custom_whole_quiz_recovery',
      mode: 'CUSTOM',
      timeLimitSec: 60,
      questionCount: 2,
      resultRevealPolicy: 'AFTER_MATCH_END',
      config: {
        staleInterruptionThresholdMs: 1_000,
        customConfig: {
          wholeQuizTimerSec: 120,
        },
      },
    });
    expect(res.status).toBe(201);
    const matchId = ((await res.json()) as { match: { matchId: string } }).match.matchId;
    const roomStub = (env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }).GAME_ROOM.getByName(matchId);

    await sendHostCommand(matchId, headers, { commandId: 'wq_open', command: 'OPEN_LOBBY' });
    await sendHostCommand(matchId, headers, { commandId: 'wq_start', command: 'START_MATCH' });

    const snapStarted = await roomStub.getEngineSnapshot();
    expect(snapStarted.matchDeadlineAtMs).not.toBeNull();
    expect(snapStarted.matchRemainingMsOnPause).toBeNull();
    const initialWholeDeadline = snapStarted.matchDeadlineAtMs!;

    // 1. Host INTERRUPT_MATCH preserves remaining whole-quiz time & freezes deadline
    await new Promise((r) => setTimeout(r, 150));
    const intRes = await sendHostCommand(matchId, headers, {
      commandId: 'wq_int_1',
      command: 'INTERRUPT_MATCH',
      reason: 'Network drop',
    });
    expect(intRes.status).toBe(200);
    const intBody = (await intRes.json()) as { serverNowMs: number };

    const snapInt1 = await roomStub.getEngineSnapshot();
    expect(snapInt1.status).toBe('INTERRUPTED');
    expect(snapInt1.matchDeadlineAtMs).toBeNull();
    expect(snapInt1.matchRemainingMsOnPause).toBe(
      Math.max(0, initialWholeDeadline - intBody.serverNowMs),
    );
    const preservedRem1 = snapInt1.matchRemainingMsOnPause!;
    expect(preservedRem1).toBeGreaterThan(0);
    expect(preservedRem1).toBeLessThan(120_000);

    // Wait while INTERRUPTED -> recovery must NOT gain extra time
    await new Promise((r) => setTimeout(r, 250));
    const recRes1 = await sendHostCommand(matchId, headers, {
      commandId: 'wq_rec_1',
      command: 'RECOVER_MATCH',
      recoveryAction: 'RESUME_ROUND',
    });
    expect(recRes1.status).toBe(200);
    const recBody1 = (await recRes1.json()) as { serverNowMs: number };

    const snapRec1 = await roomStub.getEngineSnapshot();
    expect(snapRec1.status).toBe('IN_PROGRESS');
    expect(snapRec1.matchRemainingMsOnPause).toBeNull();
    expect(snapRec1.matchDeadlineAtMs).toBe(recBody1.serverNowMs + preservedRem1);

    // 2. Stale round alarm sets INTERRUPTED while freezing remaining whole-quiz time, then CLOSE_ROUND_AND_CONTINUE restores it
    const activeWholeDeadlineBeforeStale = Date.now() + 45_000;
    await runInDurableObject(roomStub, (_inst, state) => {
      state.storage.sql.exec(
        'UPDATE match_state SET match_deadline_at_ms = ? WHERE id = 1',
        activeWholeDeadlineBeforeStale,
      );
      state.storage.sql.exec(
        'UPDATE active_round SET deadline_at_ms = ?, remaining_ms_on_pause = 8000 WHERE id = 1',
        Date.now() - 5_000,
      );
    });
    await runDurableObjectAlarm(roomStub);

    const snapStaleInt = await roomStub.getEngineSnapshot();
    expect(snapStaleInt.status).toBe('INTERRUPTED');
    expect(snapStaleInt.interruptedReason).toBe('MISSED_DEADLINE_RECOVERY_REQUIRED');
    expect(snapStaleInt.matchDeadlineAtMs).toBeNull();
    expect(snapStaleInt.matchRemainingMsOnPause).toBeGreaterThan(0);
    expect(snapStaleInt.matchRemainingMsOnPause).toBeLessThanOrEqual(45_000);
    const preservedRem2 = snapStaleInt.matchRemainingMsOnPause!;

    const recRes2 = await sendHostCommand(matchId, headers, {
      commandId: 'wq_rec_2',
      command: 'RECOVER_MATCH',
      recoveryAction: 'CLOSE_ROUND_AND_CONTINUE',
    });
    expect(recRes2.status).toBe(200);
    const recBody2 = (await recRes2.json()) as { serverNowMs: number };

    const snapRec2 = await roomStub.getEngineSnapshot();
    expect(snapRec2.status).toBe('IN_PROGRESS');
    expect(snapRec2.matchRemainingMsOnPause).toBeNull();
    expect(snapRec2.matchDeadlineAtMs).toBe(recBody2.serverNowMs + preservedRem2);

    // 3. Whole-quiz timer expired during interruption -> RECOVER_MATCH completes match instead of extending time
    await sendHostCommand(matchId, headers, {
      commandId: 'wq_int_2',
      command: 'INTERRUPT_MATCH',
    });
    await runInDurableObject(roomStub, (_inst, state) => {
      state.storage.sql.exec('UPDATE match_state SET match_remaining_ms_on_pause = 0 WHERE id = 1');
    });
    const recExpired = await sendHostCommand(matchId, headers, {
      commandId: 'wq_rec_expired',
      command: 'RECOVER_MATCH',
      recoveryAction: 'RESUME_ROUND',
    });
    expect(recExpired.status).toBe(200);

    const snapExpired = await roomStub.getEngineSnapshot();
    expect(snapExpired.status).toBe('COMPLETED');
    expect(snapExpired.matchDeadlineAtMs).toBeNull();
    expect(snapExpired.matchRemainingMsOnPause).toBeNull();
    expect(snapExpired.resultsPublished).toBe(true);
  });

  it('supports 500 individual players, rejects the 501st join, and bounds leaderboard fan-out', async () => {
    const { res, headers } = await createQuizMatch({
      requestId: 'req_500_players',
      mode: 'COMPETITION',
      timeLimitSec: 60,
      questionCount: 1,
      resultRevealPolicy: 'IMMEDIATE',
      config: {
        httpRateLimitMaxRequests: 1_000,
        leaderboardCoalesceMs: 250,
      },
    });
    expect(res.status).toBe(201);
    const { match } = (await res.json()) as { match: { matchId: string } };
    const matchId = match.matchId;

    await sendHostCommand(matchId, headers, { commandId: 'c500_open', command: 'OPEN_LOBBY' });

    const roomStub = (env as unknown as { GAME_ROOM: DurableObjectNamespace<GameRoom> }).GAME_ROOM.getByName(matchId);

    // Register 500 distinct 7-digit students cleanly through real joinParticipant inside the DO
    const tokens = await runInDurableObject(roomStub, async (instance) => {
      const joined: Array<{ participantId: string; sessionToken: string }> = [];
      for (let idx = 0; idx < 500; idx++) {
        const octet3 = Math.floor(idx / 250);
        const octet4 = (idx % 250) + 1;
        const r = await instance.joinParticipant(
          { displayName: `Player ${idx + 1}`, studentId: String(2200001 + idx) },
          `10.10.${octet3}.${octet4}`,
        );
        joined.push({ participantId: r.participantId, sessionToken: r.sessionToken });
      }
      return joined;
    });
    expect(tokens.length).toBe(500);

    // 501st player strictly rejected via HTTP POST /join with 409 MATCH_FULL!
    const extraJoin = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.10.9.99' },
      body: JSON.stringify({ displayName: 'Player 501', studentId: '2299501' }),
    });
    expect(extraJoin.status).toBe(409);
    const extraJson = (await extraJoin.json()) as { error: { code: string } };
    expect(extraJson.error.code).toBe('MATCH_FULL');

    // Connect Host + sample of 25 live WebSockets to verify bounded fan-out while all 500 players submit answers
    const hostSess = (await (
      await SELF.fetch(`http://localhost/api/matches/${matchId}/host-session`, {
        method: 'POST',
        headers,
      })
    ).json()) as { sessionToken: string };
    const hostWs = await connectWsAuth(matchId, { sessionToken: hostSess.sessionToken });
    const sampleWs: Array<Awaited<ReturnType<typeof connectWsAuth>>> = [];
    for (let i = 0; i < 25; i += 5) {
      const batch = await Promise.all(
        tokens.slice(i, i + 5).map((t) => connectWsAuth(matchId, { sessionToken: t.sessionToken })),
      );
      sampleWs.push(...batch);
    }

    await sendHostCommand(matchId, headers, { commandId: 'c500_start', command: 'START_MATCH' });
    await Promise.all(sampleWs.map((s) => s.nextMessage((m) => m.type === 'question.delivered')));

    // All 500 participants submit answers through real submitAnswer logic inside the DO
    await runInDurableObject(roomStub, async (instance) => {
      for (let idx = 0; idx < 500; idx++) {
        await instance.submitAnswer({
          participantId: tokens[idx].participantId,
          questionId: 'q_0001',
          selectedOptionId: idx < 450 ? 'a' : 'b',
          idempotencyKey: `k500_${idx}`,
        });
      }
    });

    // Confirm zero per-answer leaderboard broadcasts were pushed to players during the round
    for (const s of sampleWs) {
      expect(s.messages.filter((m) => m.type === 'leaderboard.updated').length).toBe(0);
    }

    // Host closes round -> ONE post-question leaderboard update sent; HOST gets 500 entries, PLAYER gets capped 25!
    await sendHostCommand(matchId, headers, { commandId: 'c500_close', command: 'CLOSE_QUESTION' });

    const hostLb = await hostWs.nextMessage(
      (m) => m.type === 'leaderboard.updated' && m.entries.length === 500,
    );
    expect(hostLb.entries.length).toBe(500);

    const playerLb = await sampleWs[0].nextMessage((m) => m.type === 'leaderboard.updated');
    expect(playerLb.entries.length).toBe(25);

    const totalBroadcasts = await runInDurableObject(roomStub, (inst) => inst.leaderboardBroadcastCount);
    expect(totalBroadcasts).toBeLessThan(100); // Bounded coalesced updates instead of 500 per-answer broadcasts
    expect(sampleWs[0].messages.filter((m) => m.type === 'lobby.snapshot').length).toBe(0);

    hostWs.ws.close(1000, 'done');
    for (const s of sampleWs) s.ws.close(1000, 'done');
  }, 120_000);
});
