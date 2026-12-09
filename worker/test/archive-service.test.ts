import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import {
  ArchiveError,
  ArchiveService,
  GameRoomArchiveOutbox,
  computeBackoffDelayMs,
  projectParticipantHistoryForCaller,
  type AnswerRecord,
  type ArchiveMatchInput,
  type MatchSummaryInput,
  type MatchSummaryRecord,
  type ParticipantSummaryInput,
  type QuestionSnapshotItem,
} from '../src';

const TABLES = {
  matchesTable: 'dev-nimbus-matches',
  participantsTable: 'dev-nimbus-participants',
  answersTable: 'dev-nimbus-answers',
};

function makeQuestions(count: number, padBytes = 0): QuestionSnapshotItem[] {
  const pad = padBytes > 0 ? 'x'.repeat(padBytes) : '';
  return Array.from({ length: count }, (_, i) => ({
    questionId: `q_${String(i + 1).padStart(4, '0')}`,
    orderIndex: i,
    prompt: `Sample question ${i + 1} ${pad}`.trim(),
    options: [
      { optionId: 'a', label: 'Option A' },
      { optionId: 'b', label: 'Option B' },
      { optionId: 'c', label: 'Option C' },
      { optionId: 'd', label: 'Option D' },
    ],
    correctOptionId: 'a',
    explanation: `Explanation ${i + 1}`,
    timeLimitSec: 60,
    basePoints: 500,
  }));
}

function makeAnswers(count: number, padBytes = 0): AnswerRecord[] {
  const pad = padBytes > 0 ? 'y'.repeat(padBytes) : '';
  return Array.from({ length: count }, (_, i) => ({
    questionId: `q_${String(i + 1).padStart(4, '0')}`,
    questionOrder: i,
    selectedOptionId: i % 2 === 0 ? 'a' : 'b',
    isCorrect: i % 2 === 0,
    scoreDeltaMilli: i % 2 === 0 ? 530_000 : 0,
    answerDurationMs: 4_500 + i,
    submittedAt: '2026-12-10T10:01:00.000Z',
    idempotencyKey: `idem_${i}_${pad}`.slice(0, 64 + padBytes),
  }));
}

function makeSampleArchiveInput(overrides?: {
  matchId?: string;
  questionCount?: number;
  answerCount?: number;
  answerPadBytes?: number;
  studentId?: string;
}): ArchiveMatchInput {
  const matchId = overrides?.matchId ?? 'm_unit_001';
  const qCount = overrides?.questionCount ?? 3;
  const aCount = overrides?.answerCount ?? 3;
  const summary: MatchSummaryInput = {
    matchId,
    title: 'Sample Quiz Match',
    gameType: 'LIVE_QUIZ',
    mode: 'COMPETITION',
    resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
    resultsPublished: false,
    publishedVersion: 0,
    questionCount: qCount,
    createdByAdminId: 'admin_01',
    createdAt: '2026-12-10T10:00:00.000Z',
    completedAt: '2026-12-10T10:15:00.000Z',
  };

  const participants: ParticipantSummaryInput[] = [
    {
      matchId,
      participantId: 'p_0001',
      displayName: 'Player One',
      studentId: overrides?.studentId ?? '2100001',
      scoreMilli: 1_060_000,
      totalAnswerTimeMs: 9_000,
      correctCount: 2,
      wrongCount: 1,
      unansweredCount: 0,
      visibilityChangeCount: 0,
      joinedAt: '2026-12-10T09:58:00.000Z',
      finishedAt: '2026-12-10T10:14:55.000Z',
      matchCompletedAt: summary.completedAt,
    },
  ];

  return {
    summary,
    questions: makeQuestions(qCount),
    participants,
    answersByParticipantId: {
      p_0001: makeAnswers(aCount, overrides?.answerPadBytes ?? 0),
    },
    workerId: 'worker_unit_1',
  };
}

type SendFn = (cmd: { constructor: { name: string }; input: Record<string, any> }) => Promise<any>;

function createMockDocClient(sendImpl: SendFn): DynamoDBDocumentClient {
  return { send: sendImpl } as unknown as DynamoDBDocumentClient;
}

describe('ArchiveService mocked unit tests', () => {
  test('archives a match successfully and writes summary, snapshots, participants, and answers', async () => {
    const store = {
      matches: new Map<string, Record<string, any>>(),
      participants: new Map<string, Record<string, any>>(),
      answers: new Map<string, Record<string, any>>(),
    };

    const client = createMockDocClient(async (cmd) => {
      const name = cmd.constructor.name;
      if (name === 'GetCommand') {
        const key = `${cmd.input.Key.matchId}|${cmd.input.Key.recordType}`;
        return { Item: store.matches.get(key) };
      }
      if (name === 'PutCommand') {
        const key = `${cmd.input.Item.matchId}|${cmd.input.Item.recordType}`;
        if (store.matches.has(key)) {
          const e = new Error('ConditionalCheckFailedException');
          e.name = 'ConditionalCheckFailedException';
          throw e;
        }
        store.matches.set(key, { ...cmd.input.Item });
        return {};
      }
      if (name === 'BatchWriteCommand') {
        for (const [table, reqs] of Object.entries<any[]>(cmd.input.RequestItems)) {
          for (const req of reqs) {
            const it = req.PutRequest.Item;
            if (table === TABLES.matchesTable) {
              store.matches.set(`${it.matchId}|${it.recordType}`, it);
            } else if (table === TABLES.participantsTable) {
              store.participants.set(`${it.matchId}|${it.participantId}`, it);
            } else if (table === TABLES.answersTable) {
              store.answers.set(`${it.matchParticipantKey}|${it.chunkKey}`, it);
            }
          }
        }
        return { UnprocessedItems: {} };
      }
      if (name === 'UpdateCommand') {
        const key = `${cmd.input.Key.matchId}|${cmd.input.Key.recordType}`;
        const existing = store.matches.get(key)!;
        const vals = cmd.input.ExpressionAttributeValues;
        if (cmd.input.ConditionExpression.includes('archiveStatus = :inprog')) {
          if (
            existing.archiveStatus !== vals[':inprog'] ||
            existing.archiveAttempt !== vals[':att'] ||
            existing.archiveWorkerId !== vals[':wid']
          ) {
            const e = new Error('ConditionalCheckFailedException');
            e.name = 'ConditionalCheckFailedException';
            throw e;
          }
          store.matches.set(key, {
            ...existing,
            archiveStatus: vals[':completed'],
            archivedAt: vals[':ts'],
          });
        }
        return {};
      }
      throw new Error(`Unexpected command: ${name}`);
    });

    const service = new ArchiveService({
      client,
      tables: TABLES,
      nowMs: () => 1_796_847_000_000,
    });

    const input = makeSampleArchiveInput();
    const res = await service.archiveMatch(input);
    expect(res.status).toBe('ARCHIVED');
    expect(res.attempt).toBe(1);
    expect(res.snapshotChunkCount).toBe(1);
    expect(res.participantCount).toBe(1);
    expect(res.answerBundleCount).toBe(1);

    const summary = store.matches.get('m_unit_001|SUMMARY') as MatchSummaryRecord;
    expect(summary.archiveStatus).toBe('COMPLETED');
    expect(summary.archiveDigest).toBe(res.archiveDigest);
    expect(store.participants.get('m_unit_001|p_0001')?.studentId).toBe('2100001');

    // Duplicate archive call is an idempotent NOOP with zero batch writes
    const dup = await service.archiveMatch(input);
    expect(dup.status).toBe('NOOP_ALREADY_COMPLETED');
    expect(dup.batchWriteCalls).toBe(0);
  });

  test('rejects duplicate 7-digit studentId or invalid studentId format before writing to DynamoDB', async () => {
    let calls = 0;
    const client = createMockDocClient(async () => {
      calls += 1;
      return {};
    });
    const service = new ArchiveService({ client, tables: TABLES });

    const base = makeSampleArchiveInput();
    const dupStudentInput: ArchiveMatchInput = {
      ...base,
      participants: [
        base.participants[0],
        { ...base.participants[0], participantId: 'p_0002', studentId: '2100001' },
      ],
      answersByParticipantId: { p_0001: [], p_0002: [] },
    };

    await expect(service.archiveMatch(dupStudentInput)).rejects.toMatchObject({
      code: 'DUPLICATE_STUDENT_ID',
      retryable: false,
    });
    expect(calls).toBe(0);

    const badFormatInput: ArchiveMatchInput = {
      ...base,
      participants: [{ ...base.participants[0], studentId: '12345' }],
    };
    await expect(service.archiveMatch(badFormatInput)).rejects.toMatchObject({
      code: 'INVALID_STUDENT_ID_FORMAT',
      retryable: false,
    });
    expect(calls).toBe(0);
  });

  test('retries partial BatchWriteItem UnprocessedItems with exponential backoff and jitter', async () => {
    const delays: number[] = [];
    let batchWriteAttempts = 0;
    let finalized = false;

    const client = createMockDocClient(async (cmd) => {
      const name = cmd.constructor.name;
      if (name === 'GetCommand') return { Item: undefined };
      if (name === 'PutCommand') return {};
      if (name === 'UpdateCommand') {
        if (cmd.input.ExpressionAttributeValues[':completed'] === 'COMPLETED') {
          finalized = true;
        }
        return {};
      }
      if (name === 'BatchWriteCommand') {
        batchWriteAttempts += 1;
        const table = Object.keys(cmd.input.RequestItems)[0];
        const items = cmd.input.RequestItems[table];
        // Return first item as unprocessed on first 2 calls on answers table
        if (table === TABLES.answersTable && batchWriteAttempts <= 4) {
          return {
            UnprocessedItems: {
              [table]: [items[0]],
            },
          };
        }
        return { UnprocessedItems: {} };
      }
      return {};
    });

    const service = new ArchiveService({
      client,
      tables: TABLES,
      sleepFn: async (ms) => {
        delays.push(ms);
      },
      randomFn: () => 0.5, // jitter factor = 0.75
      baseRetryDelayMs: 20,
      maxRetryDelayMs: 500,
    });

    const res = await service.archiveMatch(makeSampleArchiveInput());
    expect(res.status).toBe('ARCHIVED');
    expect(finalized).toBe(true);
    expect(res.answerStats?.unprocessedRetriedItems).toBeGreaterThanOrEqual(1);
    expect(delays.length).toBeGreaterThanOrEqual(1);
    expect(delays[0]).toBe(computeBackoffDelayMs(1, 20, 500, () => 0.5));
  });

  test('never marks COMPLETED when UnprocessedItems exhaust maxBatchAttempts', async () => {
    let lastStatusUpdate: string | undefined;
    const client = createMockDocClient(async (cmd) => {
      const name = cmd.constructor.name;
      if (name === 'GetCommand') return { Item: undefined };
      if (name === 'PutCommand') return {};
      if (name === 'BatchWriteCommand') {
        const table = Object.keys(cmd.input.RequestItems)[0];
        return { UnprocessedItems: { [table]: cmd.input.RequestItems[table] } };
      }
      if (name === 'UpdateCommand') {
        lastStatusUpdate =
          cmd.input.ExpressionAttributeValues[':completed'] ??
          cmd.input.ExpressionAttributeValues[':pending'];
        return {};
      }
      return {};
    });

    const service = new ArchiveService({
      client,
      tables: TABLES,
      sleepFn: async () => undefined,
      maxBatchAttempts: 3,
      baseRetryDelayMs: 1,
    });

    await expect(service.archiveMatch(makeSampleArchiveInput())).rejects.toMatchObject({
      code: 'UNPROCESSED_ITEMS_EXHAUSTED',
      retryable: true,
    });
    expect(lastStatusUpdate).toBe('RETRY_PENDING');
  });

  test('enforces manifest lease fencing against concurrent workers and allows takeover after expiry', async () => {
    let clockMs = 1_000_000;
    const summaryMap = new Map<string, Record<string, any>>();

    const client = createMockDocClient(async (cmd) => {
      const name = cmd.constructor.name;
      if (name === 'GetCommand') {
        return { Item: summaryMap.get('SUMMARY') };
      }
      if (name === 'PutCommand') {
        summaryMap.set('SUMMARY', { ...cmd.input.Item });
        return {};
      }
      if (name === 'BatchWriteCommand') {
        return { UnprocessedItems: {} };
      }
      if (name === 'UpdateCommand') {
        const cur = summaryMap.get('SUMMARY')!;
        const vals = cmd.input.ExpressionAttributeValues;
        const cond: string = cmd.input.ConditionExpression;
        if (cond.includes('archiveLeaseExpiresAt < :nowMs')) {
          const leaseOk =
            cur.archiveStatus !== vals[':inprog'] ||
            cur.archiveLeaseExpiresAt < vals[':nowMs'];
          if (
            cur.archiveStatus === vals[':completed'] ||
            cur.archiveAttempt !== vals[':prevAtt'] ||
            cur.archiveDigest !== vals[':digest'] ||
            !leaseOk
          ) {
            const e = new Error('ConditionalCheckFailedException');
            e.name = 'ConditionalCheckFailedException';
            throw e;
          }
          summaryMap.set('SUMMARY', {
            ...cur,
            archiveStatus: vals[':inprog'],
            archiveAttempt: vals[':nextAtt'],
            archiveWorkerId: vals[':wid'],
            archiveLeaseExpiresAt: vals[':lease'],
          });
          return {};
        }
        if (cond.includes('archiveStatus = :inprog AND archiveAttempt = :att')) {
          if (
            cur.archiveStatus !== vals[':inprog'] ||
            cur.archiveAttempt !== vals[':att'] ||
            cur.archiveWorkerId !== vals[':wid']
          ) {
            const e = new Error('ConditionalCheckFailedException');
            e.name = 'ConditionalCheckFailedException';
            throw e;
          }
          summaryMap.set('SUMMARY', {
            ...cur,
            archiveStatus: vals[':completed'] ?? vals[':pending'],
            archivedAt: vals[':ts'],
          });
          return {};
        }
      }
      return {};
    });

    const service = new ArchiveService({
      client,
      tables: TABLES,
      nowMs: () => clockMs,
      leaseDurationMs: 30_000,
    });

    const input = makeSampleArchiveInput();
    // Seed an active lease held by worker_1 (expires at 1_030_000)
    const initialService = new ArchiveService({
      client: createMockDocClient(async (cmd) => {
        if (cmd.constructor.name === 'GetCommand') return { Item: undefined };
        if (cmd.constructor.name === 'PutCommand') {
          summaryMap.set('SUMMARY', { ...cmd.input.Item });
          return {};
        }
        if (cmd.constructor.name === 'BatchWriteCommand') {
          throw Object.assign(new Error('Simulated crash'), { name: 'NetworkingError' });
        }
        return {};
      }),
      tables: TABLES,
      nowMs: () => clockMs,
      leaseDurationMs: 30_000,
      maxBatchAttempts: 1,
      maxTransientAttempts: 1,
    });

    await expect(
      initialService.archiveMatch({ ...input, workerId: 'worker_1' }),
    ).rejects.toBeInstanceOf(ArchiveError);

    // Concurrent worker_2 tries before lease expiry -> fenced!
    clockMs = 1_010_000;
    await expect(
      service.archiveMatch({ ...input, workerId: 'worker_2' }),
    ).rejects.toMatchObject({
      code: 'MANIFEST_LEASE_CONFLICT',
      category: 'CONFLICT_FENCED',
      retryable: false,
    });

    // After lease expires, worker_2 takes over attempt 2 and completes
    clockMs = 1_035_000;
    const recovered = await service.archiveMatch({ ...input, workerId: 'worker_2' });
    expect(recovered.status).toBe('ARCHIVED');
    expect(recovered.attempt).toBe(2);
  });

  test('fails fast on AccessDeniedException without transient retries and marks RETRY_PENDING', async () => {
    let batchCalls = 0;
    let markedStatus: string | undefined;

    const client = createMockDocClient(async (cmd) => {
      const name = cmd.constructor.name;
      if (name === 'GetCommand') return { Item: undefined };
      if (name === 'PutCommand') return {};
      if (name === 'BatchWriteCommand') {
        batchCalls += 1;
        const err = new Error('User is not authorized to perform dynamodb:BatchWriteItem');
        err.name = 'AccessDeniedException';
        throw err;
      }
      if (name === 'UpdateCommand') {
        markedStatus = cmd.input.ExpressionAttributeValues[':pending'];
        return {};
      }
      return {};
    });

    const service = new ArchiveService({
      client,
      tables: TABLES,
      sleepFn: async () => undefined,
      maxBatchAttempts: 5,
    });

    await expect(service.archiveMatch(makeSampleArchiveInput())).rejects.toMatchObject({
      code: 'AWS_PERMISSION_DENIED',
      category: 'PERMANENT_PERMISSION',
      retryable: false,
    });
    expect(batchCalls).toBe(1);
    expect(markedStatus).toBe('RETRY_PENDING');
  });

  test('recovers from transient network outages and preserves live-game isolation in outbox', async () => {
    let networkAttempt = 0;
    const client = createMockDocClient(async (cmd) => {
      const name = cmd.constructor.name;
      if (name === 'GetCommand') {
        networkAttempt += 1;
        if (networkAttempt <= 2) {
          throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNRESET' } });
        }
        return { Item: undefined };
      }
      if (name === 'PutCommand') return {};
      if (name === 'BatchWriteCommand') return { UnprocessedItems: {} };
      if (name === 'UpdateCommand') return {};
      return {};
    });

    const service = new ArchiveService({
      client,
      tables: TABLES,
      sleepFn: async () => undefined,
      baseRetryDelayMs: 1,
      maxTransientAttempts: 4,
    });

    const result = await service.archiveMatch(makeSampleArchiveInput());
    expect(result.status).toBe('ARCHIVED');
    expect(networkAttempt).toBe(3);

    // Total outage: GameRoomArchiveOutbox never throws onto live game path and recovers later
    let outage = true;
    const flakyService = new ArchiveService({
      client: createMockDocClient(async (cmd) => {
        if (outage) {
          throw Object.assign(new Error('network unreachable'), { name: 'NetworkingError' });
        }
        if (cmd.constructor.name === 'GetCommand') return { Item: undefined };
        if (cmd.constructor.name === 'PutCommand') return {};
        if (cmd.constructor.name === 'BatchWriteCommand') return { UnprocessedItems: {} };
        if (cmd.constructor.name === 'UpdateCommand') return {};
        return {};
      }),
      tables: TABLES,
      sleepFn: async () => undefined,
      maxTransientAttempts: 1,
    });

    const outbox = new GameRoomArchiveOutbox(() => '2026-12-10T10:16:00.000Z');
    outbox.enqueueCompletedMatch(makeSampleArchiveInput());

    const firstFlush = await outbox.flushAsync(flakyService);
    expect(firstFlush.ok).toBe(false);
    expect(firstFlush.state.status).toBe('RETRY_PENDING');
    expect(firstFlush.state.attempts).toBe(1);

    outage = false;
    const secondFlush = await outbox.flushAsync(flakyService);
    expect(secondFlush.ok).toBe(true);
    expect(secondFlush.state.status).toBe('COMPLETED');
    expect(secondFlush.state.attempts).toBe(2);
  });

  test('chunks large answer histories (>200 answers & >256 KB) cleanly below 400 KB', async () => {
    const writtenAnswerChunks: any[] = [];
    const client = createMockDocClient(async (cmd) => {
      const name = cmd.constructor.name;
      if (name === 'GetCommand') return { Item: undefined };
      if (name === 'PutCommand') return {};
      if (name === 'UpdateCommand') return {};
      if (name === 'BatchWriteCommand') {
        const items = cmd.input.RequestItems[TABLES.answersTable];
        if (items) {
          writtenAnswerChunks.push(...items.map((x: any) => x.PutRequest.Item));
        }
        return { UnprocessedItems: {} };
      }
      return {};
    });

    const service = new ArchiveService({ client, tables: TABLES });
    const res = await service.archiveMatch(
      makeSampleArchiveInput({ answerCount: 450, answerPadBytes: 750 }),
    );
    expect(res.status).toBe('ARCHIVED');
    expect(res.answerBundleCount).toBeGreaterThanOrEqual(3);
    expect(writtenAnswerChunks.map((c) => c.chunkKey)).toEqual(
      writtenAnswerChunks.map((_, i) => `CHUNK#${String(i).padStart(6, '0')}`),
    );
    for (const ch of writtenAnswerChunks) {
      expect(ch.answerCount).toBeLessThanOrEqual(200);
      expect(ch.payloadBytes).toBeLessThanOrEqual(256 * 1024);
    }
  });

  test('enforces resultRevealPolicy and cross-participant privacy in projected DTOs', () => {
    const baseInput = makeSampleArchiveInput();
    const summary: MatchSummaryRecord = {
      ...baseInput.summary,
      recordType: 'SUMMARY',
      archiveScope: 'MATCH_SUMMARY',
      snapshotChunkCount: 1,
      participantCount: 1,
      answerBundleCount: 1,
      archiveDigest: 'abc',
      archiveStatus: 'COMPLETED',
      archiveAttempt: 1,
      archiveWorkerId: 'w1',
      archiveLeaseExpiresAt: 999999999999,
      resultsPublished: false,
      resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
    };
    const participant = {
      ...baseInput.participants[0],
      negScoreMilli: -baseInput.participants[0].scoreMilli,
      answerBundleCount: 1,
    };

    // Cross-participant read blocked for students
    expect(() =>
      projectParticipantHistoryForCaller({
        summary,
        questions: baseInput.questions,
        participant,
        answers: baseInput.answersByParticipantId.p_0001,
        role: 'STUDENT',
        requesterParticipantId: 'p_other',
      }),
    ).toThrow(/denied/);

    // Before publish under AFTER_ADMIN_PUBLISH: hides answers and scores
    const hidden = projectParticipantHistoryForCaller({
      summary,
      questions: baseInput.questions,
      participant,
      answers: baseInput.answersByParticipantId.p_0001,
      role: 'STUDENT',
      requesterParticipantId: 'p_0001',
    });
    if ('answersBlockedReason' in hidden) {
      expect(hidden.answersBlockedReason).toBe('ANSWERS_HIDDEN_BY_POLICY');
      expect(hidden.participant.scoreMilli).toBeNull();
      expect(hidden.questions[0].correctOptionId).toBeUndefined();
      expect(hidden.answers).toEqual([]);
    } else {
      throw new Error('Expected Student DTO');
    }

    // After publish: reveals scores, correctOptionId, and explanations
    const revealed = projectParticipantHistoryForCaller({
      summary: { ...summary, resultsPublished: true },
      questions: baseInput.questions,
      participant,
      answers: baseInput.answersByParticipantId.p_0001,
      role: 'STUDENT',
      requesterParticipantId: 'p_0001',
    });
    if ('answersBlockedReason' in revealed) {
      expect(revealed.answersBlockedReason).toBeNull();
      expect(revealed.participant.scoreMilli).toBe(participant.scoreMilli);
      expect(revealed.questions[0].correctOptionId).toBe('a');
      expect(revealed.answers[0].isCorrect).toBe(true);
    } else {
      throw new Error('Expected Student DTO');
    }
  });
});
