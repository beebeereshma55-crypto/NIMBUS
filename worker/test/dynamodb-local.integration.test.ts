import { CreateTableCommand, DescribeTableCommand } from '@aws-sdk/client-dynamodb';
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import {
  ArchiveService,
  createWorkerDynamoContext,
  type AnswerRecord,
  type QuestionSnapshotItem,
} from '../src';

const DDB_JAR =
  process.env.DYNAMODB_LOCAL_JAR ?? '/tmp/dynamodb-local-model-validation/DynamoDBLocal.jar';
const DDB_LIB =
  process.env.DYNAMODB_LOCAL_LIB ?? '/tmp/dynamodb-local-model-validation/DynamoDBLocal_lib';
const DDB_PORT = Number(process.env.DYNAMODB_LOCAL_PORT ?? '18008');

const hasDynamoLocal = fs.existsSync(DDB_JAR);
const describeIfDdb = hasDynamoLocal ? describe : describe.skip;

async function waitForDynamoLocal(endpoint: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-amz-json-1.0',
          'X-Amz-Target': 'DynamoDB_20120810.ListTables',
        },
        body: '{}',
      });
      if (resp.status >= 200 && resp.status < 500) {
        return;
      }
    } catch {
      // Wait for JVM startup
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`DynamoDB Local failed to start on ${endpoint}`);
}

describeIfDdb('ArchiveService integration tests against DynamoDB Local', () => {
  let proc: ChildProcess | undefined;
  let service: ArchiveService;
  let clockMs = 1_796_847_000_000;

  beforeAll(async () => {
    const endpoint = `http://127.0.0.1:${DDB_PORT}`;
    proc = spawn(
      'java',
      [
        `-Djava.library.path=${DDB_LIB}`,
        '-jar',
        DDB_JAR,
        '-inMemory',
        '-port',
        String(DDB_PORT),
        '-sharedDb',
      ],
      { cwd: '/tmp', stdio: 'ignore' },
    );

    await waitForDynamoLocal(endpoint);

    const ctx = createWorkerDynamoContext({
      NIMBUS_ENV: 'dev',
      AWS_REGION: 'ap-southeast-2',
      AWS_ACCESS_KEY_ID: 'localDynamoDbTestKey',
      AWS_SECRET_ACCESS_KEY: 'localDynamoDbTestSecret',
      DYNAMODB_ENDPOINT: endpoint,
    });

    await ctx.rawClient.send(
      new CreateTableCommand({
        TableName: ctx.config.tables.matchesTable,
        BillingMode: 'PAY_PER_REQUEST',
        AttributeDefinitions: [
          { AttributeName: 'matchId', AttributeType: 'S' },
          { AttributeName: 'recordType', AttributeType: 'S' },
          { AttributeName: 'archiveScope', AttributeType: 'S' },
          { AttributeName: 'completedAt', AttributeType: 'S' },
        ],
        KeySchema: [
          { AttributeName: 'matchId', KeyType: 'HASH' },
          { AttributeName: 'recordType', KeyType: 'RANGE' },
        ],
        GlobalSecondaryIndexes: [
          {
            IndexName: 'MatchesByCompletedAt',
            KeySchema: [
              { AttributeName: 'archiveScope', KeyType: 'HASH' },
              { AttributeName: 'completedAt', KeyType: 'RANGE' },
              { AttributeName: 'matchId', KeyType: 'RANGE' },
            ],
            Projection: {
              ProjectionType: 'INCLUDE',
              NonKeyAttributes: [
                'title',
                'gameType',
                'mode',
                'archiveStatus',
                'resultsPublished',
                'resultRevealPolicy',
                'participantCount',
                'questionCount',
                'winnerTeamId',
                'tugOfWarOutcome',
                'createdByAdminId',
              ],
            },
          },
        ],
      }),
    );

    await ctx.rawClient.send(
      new CreateTableCommand({
        TableName: ctx.config.tables.participantsTable,
        BillingMode: 'PAY_PER_REQUEST',
        AttributeDefinitions: [
          { AttributeName: 'matchId', AttributeType: 'S' },
          { AttributeName: 'participantId', AttributeType: 'S' },
          { AttributeName: 'negScoreMilli', AttributeType: 'N' },
          { AttributeName: 'totalAnswerTimeMs', AttributeType: 'N' },
        ],
        KeySchema: [
          { AttributeName: 'matchId', KeyType: 'HASH' },
          { AttributeName: 'participantId', KeyType: 'RANGE' },
        ],
        GlobalSecondaryIndexes: [
          {
            IndexName: 'LeaderboardByScore',
            KeySchema: [
              { AttributeName: 'matchId', KeyType: 'HASH' },
              { AttributeName: 'negScoreMilli', KeyType: 'RANGE' },
              { AttributeName: 'totalAnswerTimeMs', KeyType: 'RANGE' },
              { AttributeName: 'participantId', KeyType: 'RANGE' },
            ],
            Projection: {
              ProjectionType: 'INCLUDE',
              NonKeyAttributes: [
                'displayName',
                'teamId',
                'scoreMilli',
                'correctCount',
                'wrongCount',
                'unansweredCount',
                'answerBundleCount',
              ],
            },
          },
        ],
      }),
    );

    await ctx.rawClient.send(
      new CreateTableCommand({
        TableName: ctx.config.tables.answersTable,
        BillingMode: 'PAY_PER_REQUEST',
        AttributeDefinitions: [
          { AttributeName: 'matchParticipantKey', AttributeType: 'S' },
          { AttributeName: 'chunkKey', AttributeType: 'S' },
        ],
        KeySchema: [
          { AttributeName: 'matchParticipantKey', KeyType: 'HASH' },
          { AttributeName: 'chunkKey', KeyType: 'RANGE' },
        ],
      }),
    );

    const desc = await ctx.rawClient.send(
      new DescribeTableCommand({ TableName: ctx.config.tables.matchesTable }),
    );
    expect(desc.Table?.TableStatus).toBe('ACTIVE');

    service = new ArchiveService({
      client: ctx.docClient,
      tables: ctx.config.tables,
      nowMs: () => clockMs,
    });
  }, 20_000);

  afterAll(async () => {
    if (proc) {
      proc.kill('SIGTERM');
    }
  });

  test('archives quiz + tug matches, queries GSIs with shared ranks, publishes, and exports answers', async () => {
    const questions: QuestionSnapshotItem[] = [
      {
        questionId: 'q_001',
        orderIndex: 0,
        prompt: 'What is 2 + 2?',
        options: [
          { optionId: 'a', label: '4' },
          { optionId: 'b', label: '5' },
        ],
        correctOptionId: 'a',
        explanation: 'Basic arithmetic',
        timeLimitSec: 60,
        basePoints: 500,
      },
    ];

    const quizParticipants = Array.from({ length: 25 }, (_, idx) => {
      const n = idx + 1;
      // Tie participants 3 and 4, and tie across page boundary 10 and 11 (pageLimit = 10)
      let scoreMilli = (30 - n) * 10_000;
      let timeMs = 5_000 + n;
      if (n === 3 || n === 4) {
        scoreMilli = 270_000;
        timeMs = 5_003;
      }
      if (n === 10 || n === 11) {
        scoreMilli = 200_000;
        timeMs = 5_010;
      }
      return {
        matchId: 'm_int_quiz_01',
        participantId: `p_${String(n).padStart(4, '0')}`,
        displayName: `Student ${n}`,
        studentId: String(2100000 + n),
        scoreMilli,
        totalAnswerTimeMs: timeMs,
        correctCount: 1,
        wrongCount: 0,
        unansweredCount: 0,
        visibilityChangeCount: idx % 3,
        joinedAt: '2026-12-10T11:00:00.000Z',
        finishedAt: '2026-12-10T11:05:00.000Z',
        matchCompletedAt: '2026-12-10T11:06:00.000Z',
      };
    });

    const answersByParticipantId: Record<string, AnswerRecord[]> = {};
    for (const p of quizParticipants) {
      answersByParticipantId[p.participantId] = [
        {
          questionId: 'q_001',
          questionOrder: 0,
          selectedOptionId: 'a',
          isCorrect: true,
          scoreDeltaMilli: 520_000,
          answerDurationMs: p.totalAnswerTimeMs,
          submittedAt: '2026-12-10T11:01:00.000Z',
        },
      ];
    }

    const quizResult = await service.archiveMatch({
      summary: {
        matchId: 'm_int_quiz_01',
        title: 'Integration Quiz',
        gameType: 'LIVE_QUIZ',
        mode: 'COMPETITION',
        resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
        resultsPublished: false,
        publishedVersion: 0,
        questionCount: 1,
        createdByAdminId: 'admin_01',
        createdAt: '2026-12-10T10:55:00.000Z',
        completedAt: '2026-12-10T11:06:00.000Z',
      },
      questions,
      participants: quizParticipants,
      answersByParticipantId,
      workerId: 'worker_int_1',
    });

    expect(quizResult.status).toBe('ARCHIVED');
    expect(quizResult.participantCount).toBe(25);

    // AP6: Leaderboard pagination preserves shared ranks and excludes studentId & visibilityChangeCount
    const lb = await service.getFullLeaderboardWithSharedRanks('m_int_quiz_01', 10);
    expect(lb.pages).toBe(3);
    expect(lb.items).toHaveLength(25);
    expect(lb.items[2].rank).toBe(3);
    expect(lb.items[3].rank).toBe(3);
    expect(lb.items[4].rank).toBe(5);
    expect(lb.items[9].rank).toBe(10);
    expect(lb.items[10].rank).toBe(10);
    expect(lb.items[11].rank).toBe(12);
    for (const item of lb.items) {
      expect((item as unknown as Record<string, unknown>).studentId).toBeUndefined();
      expect((item as unknown as Record<string, unknown>).visibilityChangeCount).toBeUndefined();
    }

    // AP8 + AP9: Hidden before publish, revealed after publish
    const beforePublish = await service.getParticipantHistory({
      matchId: 'm_int_quiz_01',
      participantId: 'p_0001',
      requesterRole: 'STUDENT',
      requesterParticipantId: 'p_0001',
    });
    if ('answersBlockedReason' in beforePublish) {
      expect(beforePublish.answersBlockedReason).toBe('ANSWERS_HIDDEN_BY_POLICY');
      expect(beforePublish.participant.studentId).toBe('2100001');
    } else {
      throw new Error('Expected Student DTO');
    }

    await service.publishResults({
      matchId: 'm_int_quiz_01',
      publishedVersion: 1,
      publishedAt: '2026-12-10T11:10:00.000Z',
    });

    const afterPublish = await service.getParticipantHistory({
      matchId: 'm_int_quiz_01',
      participantId: 'p_0001',
      requesterRole: 'STUDENT',
      requesterParticipantId: 'p_0001',
    });
    if ('answersBlockedReason' in afterPublish) {
      expect(afterPublish.answersBlockedReason).toBeNull();
      expect(afterPublish.questions[0].correctOptionId).toBe('a');
    } else {
      throw new Error('Expected Student DTO');
    }

    // AP10: Full-match answer export
    const exported = await service.exportMatchAnswers('m_int_quiz_01');
    expect(Object.keys(exported)).toHaveLength(25);
    expect(exported.p_0001).toHaveLength(1);

    // Archive a newer Tug of War match and verify AP7 descending order
    await service.archiveMatch({
      summary: {
        matchId: 'm_int_tug_02',
        title: 'Integration Tug of War',
        gameType: 'TUG_OF_WAR',
        mode: 'COMPETITION',
        winnerTeamId: 'B',
        tugOfWarOutcome: {
          teams: {
            A: {
              teamId: 'A',
              teamName: 'Alpha',
              playerCount: 1,
              scoreMilli: 500_000,
              totalAnswerTimeMs: 12_000,
            },
            B: {
              teamId: 'B',
              teamName: 'Beta',
              playerCount: 1,
              scoreMilli: 500_000,
              totalAnswerTimeMs: 9_500,
            },
          },
          winnerTeamId: 'B',
          tieBreakOutcome: 'LOWER_AGGREGATE_TIME',
          ropeFinalPosition: -1,
        },
        resultRevealPolicy: 'AFTER_MATCH_END',
        resultsPublished: true,
        resultsPublishedAt: '2026-12-10T12:00:00.000Z',
        publishedVersion: 1,
        questionCount: 1,
        createdByAdminId: 'admin_01',
        createdAt: '2026-12-10T11:50:00.000Z',
        completedAt: '2026-12-10T12:00:00.000Z',
      },
      questions,
      participants: [
        {
          matchId: 'm_int_tug_02',
          participantId: 'p_tug_a1',
          displayName: 'Alpha 1',
          studentId: '2200001',
          teamId: 'A',
          scoreMilli: 500_000,
          totalAnswerTimeMs: 12_000,
          correctCount: 1,
          wrongCount: 0,
          unansweredCount: 0,
          visibilityChangeCount: 0,
          joinedAt: '2026-12-10T11:48:00.000Z',
          finishedAt: '2026-12-10T11:59:00.000Z',
          matchCompletedAt: '2026-12-10T12:00:00.000Z',
        },
        {
          matchId: 'm_int_tug_02',
          participantId: 'p_tug_b1',
          displayName: 'Beta 1',
          studentId: '2200002',
          teamId: 'B',
          scoreMilli: 500_000,
          totalAnswerTimeMs: 9_500,
          correctCount: 1,
          wrongCount: 0,
          unansweredCount: 0,
          visibilityChangeCount: 0,
          joinedAt: '2026-12-10T11:48:00.000Z',
          finishedAt: '2026-12-10T11:59:00.000Z',
          matchCompletedAt: '2026-12-10T12:00:00.000Z',
        },
      ],
      answersByParticipantId: {
        p_tug_a1: [],
        p_tug_b1: [],
      },
      workerId: 'worker_int_2',
    });

    const recent = await service.listRecentCompletedMatches({ limit: 10 });
    expect(recent.items.map((m) => m.matchId)).toEqual(['m_int_tug_02', 'm_int_quiz_01']);

    // Duplicate archive call on completed match is NOOP
    const dupRes = await service.archiveMatch({
      summary: {
        matchId: 'm_int_quiz_01',
        title: 'Integration Quiz',
        gameType: 'LIVE_QUIZ',
        mode: 'COMPETITION',
        resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
        resultsPublished: false,
        publishedVersion: 0,
        questionCount: 1,
        createdByAdminId: 'admin_01',
        createdAt: '2026-12-10T10:55:00.000Z',
        completedAt: '2026-12-10T11:06:00.000Z',
      },
      questions,
      participants: quizParticipants,
      answersByParticipantId,
      workerId: 'worker_int_retry',
    });
    expect(dupRes.status).toBe('NOOP_ALREADY_COMPLETED');
    expect(dupRes.batchWriteCalls).toBe(0);
  });
});
