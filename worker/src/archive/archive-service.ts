import {
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import type { ArchiveTableNames } from '../aws/env';
import {
  chunkAnswers,
  chunkQuestions,
  computeArchiveDigest,
  validateSafeId,
  validateTugOfWarOutcome,
  validateUniqueParticipants,
} from './chunking';
import { ArchiveError, classifyAwsError, redactSecretPatterns } from './errors';
import { batchGetWithRetry, batchWriteWithRetry, withTransientRetry } from './retry';
import type {
  AdminParticipantHistoryResult,
  AnswerChunkRecord,
  AnswerRecord,
  CallerRole,
  LeaderboardEntry,
  LeaderboardPageResult,
  MatchSummaryInput,
  MatchSummaryRecord,
  ParticipantHistoryDto,
  ParticipantSummaryRecord,
  QuestionSnapshotChunkRecord,
  QuestionSnapshotItem,
  RankCursorState,
  RecentMatchesPageResult,
  ResultRevealPolicy,
  ArchiveMatchInput,
  ArchiveMatchResult,
} from './types';

export const MATCHES_BY_COMPLETED_AT_INDEX = 'MatchesByCompletedAt';
export const LEADERBOARD_BY_SCORE_INDEX = 'LeaderboardByScore';
export const DEFAULT_LEASE_DURATION_MS = 30_000;

export interface ArchiveServiceOptions {
  readonly client: DynamoDBDocumentClient;
  readonly tables: ArchiveTableNames;
  readonly nowMs?: () => number;
  readonly sleepFn?: (ms: number) => Promise<void>;
  readonly randomFn?: () => number;
  readonly leaseDurationMs?: number;
  readonly maxBatchAttempts?: number;
  readonly maxTransientAttempts?: number;
  readonly baseRetryDelayMs?: number;
  readonly maxRetryDelayMs?: number;
  readonly participantBatchConcurrency?: number;
  readonly answerBatchConcurrency?: number;
}

interface ClaimResult {
  readonly claimed: boolean;
  readonly attempt: number;
  readonly existingDoc?: MatchSummaryRecord;
}

/**
 * Pure projection helper enforcing NIMBUS resultRevealPolicy and cross-participant isolation
 * before returning archived match data to a student or admin caller.
 */
export function projectParticipantHistoryForCaller(params: {
  readonly summary: MatchSummaryRecord;
  readonly questions: readonly QuestionSnapshotItem[];
  readonly participant: ParticipantSummaryRecord;
  readonly answers: readonly AnswerRecord[];
  readonly role: CallerRole;
  readonly requesterParticipantId?: string;
}): AdminParticipantHistoryResult | ParticipantHistoryDto {
  const { summary, questions, participant, answers, role, requesterParticipantId } = params;

  if (role === 'ADMIN') {
    return { summary, questions, participant, answers };
  }

  if (requesterParticipantId !== participant.participantId) {
    throw new ArchiveError({
      code: 'FORBIDDEN_PARTICIPANT_HISTORY',
      message: 'Cross-participant history access denied',
      category: 'FORBIDDEN',
      retryable: false,
    });
  }

  const policy = summary.resultRevealPolicy;
  const published = summary.resultsPublished;
  const canRevealAnswers =
    policy === 'IMMEDIATE' ||
    ((policy === 'AFTER_MATCH_END' || policy === 'AFTER_ADMIN_PUBLISH' || policy === 'WINNERS_ONLY') &&
      published);
  const canRevealScore = (policy === 'SCORE_ONLY' && published) || canRevealAnswers;

  const safeQuestions = questions.map((q) => {
    const base = {
      questionId: q.questionId,
      orderIndex: q.orderIndex,
      prompt: q.prompt,
      options: q.options,
      timeLimitSec: q.timeLimitSec,
      basePoints: q.basePoints,
    };
    return canRevealAnswers
      ? { ...base, correctOptionId: q.correctOptionId, explanation: q.explanation }
      : base;
  });

  const safeAnswers = canRevealScore
    ? answers.map((a) => {
        const base = {
          questionId: a.questionId,
          questionOrder: a.questionOrder,
          selectedOptionId: a.selectedOptionId,
          answerDurationMs: a.answerDurationMs,
          submittedAt: a.submittedAt,
        };
        return canRevealAnswers
          ? { ...base, isCorrect: a.isCorrect, scoreDeltaMilli: a.scoreDeltaMilli }
          : base;
      })
    : [];

  return {
    resultsPublished: published,
    resultRevealPolicy: policy,
    questions: safeQuestions,
    participant: {
      participantId: participant.participantId,
      displayName: participant.displayName,
      studentId: participant.studentId,
      teamId: participant.teamId,
      scoreMilli: canRevealScore ? participant.scoreMilli : null,
      totalAnswerTimeMs: canRevealScore ? participant.totalAnswerTimeMs : null,
    },
    answers: safeAnswers,
    answersBlockedReason: canRevealAnswers ? null : 'ANSWERS_HIDDEN_BY_POLICY',
  };
}

/**
 * Manages asynchronous archival of completed NIMBUS matches to DynamoDB
 * and read queries (AP1-AP10) from docs/DATA_MODEL.md.
 */
export class ArchiveService {
  private readonly client: DynamoDBDocumentClient;
  private readonly tables: ArchiveTableNames;
  private readonly nowMs: () => number;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly randomFn?: () => number;
  private readonly leaseDurationMs: number;
  private readonly maxBatchAttempts: number;
  private readonly maxTransientAttempts: number;
  private readonly baseRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly participantBatchConcurrency: number;
  private readonly answerBatchConcurrency: number;

  constructor(options: ArchiveServiceOptions) {
    this.client = options.client;
    this.tables = options.tables;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.sleepFn = options.sleepFn;
    this.randomFn = options.randomFn;
    this.leaseDurationMs = options.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS;
    this.maxBatchAttempts = options.maxBatchAttempts ?? 8;
    this.maxTransientAttempts = options.maxTransientAttempts ?? 5;
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? 50;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 2_000;
    this.participantBatchConcurrency = options.participantBatchConcurrency ?? 2;
    this.answerBatchConcurrency = options.answerBatchConcurrency ?? 4;
  }

  private get retryDefaults() {
    return {
      maxAttempts: this.maxTransientAttempts,
      baseDelayMs: this.baseRetryDelayMs,
      maxDelayMs: this.maxRetryDelayMs,
      sleepFn: this.sleepFn,
      randomFn: this.randomFn,
    };
  }

  private get batchRetryDefaults() {
    return {
      maxAttempts: this.maxBatchAttempts,
      baseDelayMs: this.baseRetryDelayMs,
      maxDelayMs: this.maxRetryDelayMs,
      sleepFn: this.sleepFn,
      randomFn: this.randomFn,
    };
  }

  /**
   * AP1-AP4: Deterministically chunks frozen match state, claims the fenced archive
   * manifest, writes snapshots/participants/answers with bounded concurrency and
   * UnprocessedItems retry, and marks COMPLETED only after all writes succeed.
   */
  public async archiveMatch(input: ArchiveMatchInput): Promise<ArchiveMatchResult> {
    const { summary, questions, participants, answersByParticipantId, workerId } = input;
    validateSafeId(summary.matchId, 'matchId');
    validateSafeId(workerId, 'workerId');
    validateUniqueParticipants(participants);
    validateTugOfWarOutcome(summary, participants);

    const snapshotChunks = await chunkQuestions(summary.matchId, questions);

    const sortedParticipants = [...participants].sort((a, b) =>
      a.participantId.localeCompare(b.participantId),
    );
    const participantRecords: ParticipantSummaryRecord[] = [];
    const answerChunks: AnswerChunkRecord[] = [];

    for (const p of sortedParticipants) {
      const pAnswers = answersByParticipantId[p.participantId] ?? [];
      const pChunks = await chunkAnswers(
        summary.matchId,
        p.participantId,
        summary.completedAt,
        pAnswers,
      );
      answerChunks.push(...pChunks);
      participantRecords.push({
        ...p,
        negScoreMilli: -p.scoreMilli,
        answerBundleCount: pChunks.length,
      });
    }

    const archiveDigest = await computeArchiveDigest({
      matchId: summary.matchId,
      snapshotChunks,
      participantCount: participantRecords.length,
      answerChunks,
    });

    const claim = await this.claimArchiveManifest({
      summary,
      snapshotChunkCount: snapshotChunks.length,
      participantCount: participantRecords.length,
      answerBundleCount: answerChunks.length,
      archiveDigest,
      workerId,
    });

    if (!claim.claimed) {
      const existing = claim.existingDoc!;
      return {
        status: 'NOOP_ALREADY_COMPLETED',
        attempt: existing.archiveAttempt,
        archiveDigest: existing.archiveDigest,
        snapshotChunkCount: existing.snapshotChunkCount,
        participantCount: existing.participantCount,
        answerBundleCount: existing.answerBundleCount,
        batchWriteCalls: 0,
      };
    }

    try {
      // AP2: Write immutable question snapshot chunks (maxConcurrency = 1)
      const snapshotStats = await batchWriteWithRetry(
        this.client,
        this.tables.matchesTable,
        snapshotChunks as unknown as Record<string, unknown>[],
        { ...this.batchRetryDefaults, maxConcurrency: 1 },
      );

      // AP3: Write participant summaries with controlled concurrency (2-4) to stay under 1,000 WCU/s partition ceiling
      const participantStats = await batchWriteWithRetry(
        this.client,
        this.tables.participantsTable,
        participantRecords as unknown as Record<string, unknown>[],
        {
          ...this.batchRetryDefaults,
          maxConcurrency: this.participantBatchConcurrency,
        },
      );

      // AP4: Write sharded answer chunks (distinct matchId#participantId partitions)
      const answerStats = await batchWriteWithRetry(
        this.client,
        this.tables.answersTable,
        answerChunks as unknown as Record<string, unknown>[],
        {
          ...this.batchRetryDefaults,
          maxConcurrency: this.answerBatchConcurrency,
        },
      );

      // AP1 finalize: Only mark COMPLETED after every chunk & participant write is confirmed
      await this.finalizeArchiveManifest({
        matchId: summary.matchId,
        attempt: claim.attempt,
        workerId,
        archivedAt: new Date(this.nowMs()).toISOString(),
      });

      return {
        status: 'ARCHIVED',
        attempt: claim.attempt,
        archiveDigest,
        snapshotChunkCount: snapshotChunks.length,
        participantCount: participantRecords.length,
        answerBundleCount: answerChunks.length,
        batchWriteCalls:
          snapshotStats.batchesSent + participantStats.batchesSent + answerStats.batchesSent,
        snapshotStats,
        participantStats,
        answerStats,
      };
    } catch (err) {
      const classified = classifyAwsError(err);
      await this.markRetryPendingBestEffort({
        matchId: summary.matchId,
        attempt: claim.attempt,
        workerId,
        error: classified,
      });
      throw classified;
    }
  }

  private async claimArchiveManifest(params: {
    readonly summary: MatchSummaryInput;
    readonly snapshotChunkCount: number;
    readonly participantCount: number;
    readonly answerBundleCount: number;
    readonly archiveDigest: string;
    readonly workerId: string;
  }): Promise<ClaimResult> {
    const {
      summary,
      snapshotChunkCount,
      participantCount,
      answerBundleCount,
      archiveDigest,
      workerId,
    } = params;
    const now = this.nowMs();
    const leaseExpiresAt = now + this.leaseDurationMs;

    const existingResp = await withTransientRetry(
      () =>
        this.client.send(
          new GetCommand({
            TableName: this.tables.matchesTable,
            Key: { matchId: summary.matchId, recordType: 'SUMMARY' },
            ConsistentRead: true,
          }),
        ),
      this.retryDefaults,
    );

    const existing = existingResp.Item as MatchSummaryRecord | undefined;
    if (!existing) {
      const initialDoc: MatchSummaryRecord = {
        ...summary,
        recordType: 'SUMMARY',
        archiveScope: 'MATCH_SUMMARY',
        snapshotChunkCount,
        participantCount,
        answerBundleCount,
        archiveDigest,
        archiveStatus: 'IN_PROGRESS',
        archiveAttempt: 1,
        archiveWorkerId: workerId,
        archiveLeaseExpiresAt: leaseExpiresAt,
      };

      try {
        await withTransientRetry(
          () =>
            this.client.send(
              new PutCommand({
                TableName: this.tables.matchesTable,
                Item: initialDoc,
                ConditionExpression: 'attribute_not_exists(matchId)',
              }),
            ),
          this.retryDefaults,
        );
        return { claimed: true, attempt: 1 };
      } catch (err) {
        throw classifyAwsError(err);
      }
    }

    if (existing.archiveStatus === 'COMPLETED') {
      return { claimed: false, attempt: existing.archiveAttempt, existingDoc: existing };
    }

    if (existing.archiveDigest !== archiveDigest) {
      throw new ArchiveError({
        code: 'ARCHIVE_DIGEST_MISMATCH',
        message: `Immutable archive digest mismatch on retry for match "${summary.matchId}"`,
        category: 'PERMANENT_VALIDATION',
        retryable: false,
      });
    }

    const nextAttempt = existing.archiveAttempt + 1;
    try {
      await withTransientRetry(
        () =>
          this.client.send(
            new UpdateCommand({
              TableName: this.tables.matchesTable,
              Key: { matchId: summary.matchId, recordType: 'SUMMARY' },
              UpdateExpression:
                'SET archiveStatus = :inprog, archiveAttempt = :nextAtt, archiveWorkerId = :wid, archiveLeaseExpiresAt = :lease',
              ConditionExpression:
                'archiveStatus <> :completed AND archiveAttempt = :prevAtt AND archiveDigest = :digest AND (archiveStatus <> :inprog OR archiveLeaseExpiresAt < :nowMs)',
              ExpressionAttributeValues: {
                ':inprog': 'IN_PROGRESS',
                ':completed': 'COMPLETED',
                ':nextAtt': nextAttempt,
                ':prevAtt': existing.archiveAttempt,
                ':digest': archiveDigest,
                ':wid': workerId,
                ':lease': leaseExpiresAt,
                ':nowMs': now,
              },
            }),
          ),
        this.retryDefaults,
      );
      return { claimed: true, attempt: nextAttempt };
    } catch (err) {
      throw classifyAwsError(err);
    }
  }

  private async finalizeArchiveManifest(params: {
    readonly matchId: string;
    readonly attempt: number;
    readonly workerId: string;
    readonly archivedAt: string;
  }): Promise<void> {
    try {
      await withTransientRetry(
        () =>
          this.client.send(
            new UpdateCommand({
              TableName: this.tables.matchesTable,
              Key: { matchId: params.matchId, recordType: 'SUMMARY' },
              UpdateExpression:
                'SET archiveStatus = :completed, archivedAt = :ts REMOVE lastErrorCode, lastErrorMessage, lastFailedAt',
              ConditionExpression:
                'archiveStatus = :inprog AND archiveAttempt = :att AND archiveWorkerId = :wid',
              ExpressionAttributeValues: {
                ':completed': 'COMPLETED',
                ':inprog': 'IN_PROGRESS',
                ':att': params.attempt,
                ':wid': params.workerId,
                ':ts': params.archivedAt,
              },
            }),
          ),
        this.retryDefaults,
      );
    } catch (err) {
      throw classifyAwsError(err);
    }
  }

  private async markRetryPendingBestEffort(params: {
    readonly matchId: string;
    readonly attempt: number;
    readonly workerId: string;
    readonly error: ArchiveError;
  }): Promise<void> {
    try {
      await this.client.send(
        new UpdateCommand({
          TableName: this.tables.matchesTable,
          Key: { matchId: params.matchId, recordType: 'SUMMARY' },
          UpdateExpression:
            'SET archiveStatus = :pending, lastErrorCode = :errCode, lastErrorMessage = :errMsg, lastFailedAt = :failedAt',
          ConditionExpression:
            'archiveStatus = :inprog AND archiveAttempt = :att AND archiveWorkerId = :wid',
          ExpressionAttributeValues: {
            ':pending': 'RETRY_PENDING',
            ':inprog': 'IN_PROGRESS',
            ':att': params.attempt,
            ':wid': params.workerId,
            ':errCode': params.error.code,
            ':errMsg': redactSecretPatterns(params.error.message).slice(0, 500),
            ':failedAt': new Date(this.nowMs()).toISOString(),
          },
        }),
      );
    } catch {
      // Secondary outage during failure recording must not mask the primary error;
      // archiveLeaseExpiresAt bounds stale lock recovery on subsequent retries.
    }
  }

  /**
   * AP9: Conditionally publishes match results using monotonic publishedVersion.
   */
  public async publishResults(params: {
    readonly matchId: string;
    readonly publishedVersion: number;
    readonly publishedAt: string;
    readonly resultRevealPolicy?: ResultRevealPolicy;
  }): Promise<MatchSummaryRecord> {
    validateSafeId(params.matchId, 'matchId');

    const updateExpr = params.resultRevealPolicy
      ? 'SET resultsPublished = :pub, resultsPublishedAt = :ts, publishedVersion = :ver, resultRevealPolicy = :pol'
      : 'SET resultsPublished = :pub, resultsPublishedAt = :ts, publishedVersion = :ver';

    const exprValues: Record<string, unknown> = {
      ':pub': true,
      ':ts': params.publishedAt,
      ':ver': params.publishedVersion,
    };
    if (params.resultRevealPolicy) {
      exprValues[':pol'] = params.resultRevealPolicy;
    }

    const resp = await withTransientRetry(
      () =>
        this.client.send(
          new UpdateCommand({
            TableName: this.tables.matchesTable,
            Key: { matchId: params.matchId, recordType: 'SUMMARY' },
            UpdateExpression: updateExpr,
            ConditionExpression: 'attribute_exists(matchId) AND publishedVersion < :ver',
            ExpressionAttributeValues: exprValues,
            ReturnValues: 'ALL_NEW',
          }),
        ),
      this.retryDefaults,
    );

    return resp.Attributes as MatchSummaryRecord;
  }

  /**
   * AP5: Fetches archived match summary, Tug of War outcome, and reveal metadata.
   */
  public async getMatchSummary(matchId: string): Promise<MatchSummaryRecord | null> {
    validateSafeId(matchId, 'matchId');
    const resp = await withTransientRetry(
      () =>
        this.client.send(
          new GetCommand({
            TableName: this.tables.matchesTable,
            Key: { matchId, recordType: 'SUMMARY' },
          }),
        ),
      this.retryDefaults,
    );
    return (resp.Item as MatchSummaryRecord | undefined) ?? null;
  }

  /**
   * AP7: Lists recent completed matches for admin console via sparse GSI MatchesByCompletedAt.
   */
  public async listRecentCompletedMatches(params: {
    readonly limit?: number;
    readonly exclusiveStartKey?: Record<string, unknown>;
  } = {}): Promise<RecentMatchesPageResult> {
    const resp = await withTransientRetry(
      () =>
        this.client.send(
          new QueryCommand({
            TableName: this.tables.matchesTable,
            IndexName: MATCHES_BY_COMPLETED_AT_INDEX,
            KeyConditionExpression: 'archiveScope = :scope',
            ExpressionAttributeValues: { ':scope': 'MATCH_SUMMARY' },
            ScanIndexForward: false,
            Limit: params.limit ?? 25,
            ExclusiveStartKey: params.exclusiveStartKey,
          }),
        ),
      this.retryDefaults,
    );

    return {
      items: (resp.Items ?? []) as Partial<MatchSummaryRecord>[],
      lastEvaluatedKey: resp.LastEvaluatedKey as Record<string, unknown> | undefined,
    };
  }

  /**
   * AP6: Reads one page of LeaderboardByScore and assigns shared ranks strictly by
   * (scoreMilli DESC, totalAnswerTimeMs ASC), independent of participantId.
   */
  public async getLeaderboardPage(params: {
    readonly matchId: string;
    readonly limit?: number;
    readonly exclusiveStartKey?: Record<string, unknown>;
    readonly previousRankState?: RankCursorState;
  }): Promise<LeaderboardPageResult> {
    validateSafeId(params.matchId, 'matchId');

    const resp = await withTransientRetry(
      () =>
        this.client.send(
          new QueryCommand({
            TableName: this.tables.participantsTable,
            IndexName: LEADERBOARD_BY_SCORE_INDEX,
            KeyConditionExpression: 'matchId = :m',
            ExpressionAttributeValues: { ':m': params.matchId },
            ScanIndexForward: true,
            Limit: params.limit ?? 50,
            ExclusiveStartKey: params.exclusiveStartKey,
          }),
        ),
      this.retryDefaults,
    );

    let seenCount = params.previousRankState?.seenCount ?? 0;
    let lastScoreMilli = params.previousRankState?.lastScoreMilli;
    let lastTotalAnswerTimeMs = params.previousRankState?.lastTotalAnswerTimeMs;
    let lastRank = params.previousRankState?.lastRank ?? 0;

    const entries: LeaderboardEntry[] = [];
    for (const raw of resp.Items ?? []) {
      const scoreMilli = Number(raw.scoreMilli);
      const totalAnswerTimeMs = Number(raw.totalAnswerTimeMs);
      seenCount += 1;

      let rank: number;
      if (scoreMilli === lastScoreMilli && totalAnswerTimeMs === lastTotalAnswerTimeMs) {
        rank = lastRank;
      } else {
        rank = seenCount;
        lastScoreMilli = scoreMilli;
        lastTotalAnswerTimeMs = totalAnswerTimeMs;
        lastRank = rank;
      }

      entries.push({
        matchId: String(raw.matchId),
        participantId: String(raw.participantId),
        displayName: String(raw.displayName),
        ...(raw.teamId !== undefined ? { teamId: raw.teamId as 'A' | 'B' } : {}),
        scoreMilli,
        totalAnswerTimeMs,
        correctCount: Number(raw.correctCount),
        wrongCount: Number(raw.wrongCount),
        unansweredCount: Number(raw.unansweredCount),
        answerBundleCount: Number(raw.answerBundleCount),
        rank,
      });
    }

    return {
      items: entries,
      lastEvaluatedKey: resp.LastEvaluatedKey as Record<string, unknown> | undefined,
      rankState: {
        seenCount,
        lastScoreMilli,
        lastTotalAnswerTimeMs,
        lastRank,
      },
    };
  }

  /**
   * AP6 helper: Reads all LeaderboardByScore pages with cross-page shared rank continuity.
   */
  public async getFullLeaderboardWithSharedRanks(
    matchId: string,
    pageLimit = 50,
  ): Promise<{ readonly pages: number; readonly items: readonly LeaderboardEntry[] }> {
    const allItems: LeaderboardEntry[] = [];
    let pages = 0;
    let exclusiveStartKey: Record<string, unknown> | undefined;
    let rankState: RankCursorState | undefined;

    do {
      const page = await this.getLeaderboardPage({
        matchId,
        limit: pageLimit,
        exclusiveStartKey,
        previousRankState: rankState,
      });
      pages += 1;
      allItems.push(...page.items);
      exclusiveStartKey = page.lastEvaluatedKey;
      rankState = page.rankState;
    } while (exclusiveStartKey);

    return { pages, items: allItems };
  }

  /**
   * AP8 helper: Queries and reassembles ordered question snapshot chunks for a match.
   */
  public async getMatchSnapshot(matchId: string): Promise<QuestionSnapshotItem[]> {
    validateSafeId(matchId, 'matchId');
    const chunks: QuestionSnapshotChunkRecord[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;

    do {
      const resp = await withTransientRetry(
        () =>
          this.client.send(
            new QueryCommand({
              TableName: this.tables.matchesTable,
              KeyConditionExpression: 'matchId = :m AND begins_with(recordType, :prefix)',
              ExpressionAttributeValues: {
                ':m': matchId,
                ':prefix': 'SNAPSHOT#',
              },
              ScanIndexForward: true,
              ExclusiveStartKey: exclusiveStartKey,
            }),
          ),
        this.retryDefaults,
      );
      chunks.push(...((resp.Items ?? []) as QuestionSnapshotChunkRecord[]));
      exclusiveStartKey = resp.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (exclusiveStartKey);

    chunks.sort((a, b) => a.chunkIndex - b.chunkIndex);
    return chunks.flatMap((c) => c.questions);
  }

  /**
   * AP8: Loads archived summary, question snapshot, participant record, and chunked answer
   * history, enforcing resultRevealPolicy and cross-participant isolation for students.
   */
  public async getParticipantHistory(params: {
    readonly matchId: string;
    readonly participantId: string;
    readonly requesterRole: CallerRole;
    readonly requesterParticipantId?: string;
  }): Promise<AdminParticipantHistoryResult | ParticipantHistoryDto> {
    validateSafeId(params.matchId, 'matchId');
    validateSafeId(params.participantId, 'participantId');

    if (
      params.requesterRole === 'STUDENT' &&
      params.requesterParticipantId !== params.participantId
    ) {
      throw new ArchiveError({
        code: 'FORBIDDEN_PARTICIPANT_HISTORY',
        message: 'Cross-participant history access denied',
        category: 'FORBIDDEN',
        retryable: false,
      });
    }

    const [summary, questions, participantResp, answerChunks] = await Promise.all([
      this.getMatchSummary(params.matchId),
      this.getMatchSnapshot(params.matchId),
      withTransientRetry(
        () =>
          this.client.send(
            new GetCommand({
              TableName: this.tables.participantsTable,
              Key: {
                matchId: params.matchId,
                participantId: params.participantId,
              },
            }),
          ),
        this.retryDefaults,
      ),
      this.queryParticipantAnswerChunks(params.matchId, params.participantId),
    ]);

    if (!summary) {
      throw new ArchiveError({
        code: 'ARCHIVE_NOT_FOUND',
        message: `Archived match "${params.matchId}" not found`,
        category: 'PERMANENT_VALIDATION',
        retryable: false,
      });
    }

    const participant = participantResp.Item as ParticipantSummaryRecord | undefined;
    if (!participant) {
      throw new ArchiveError({
        code: 'PARTICIPANT_NOT_FOUND',
        message: `Archived participant "${params.participantId}" not found in match "${params.matchId}"`,
        category: 'PERMANENT_VALIDATION',
        retryable: false,
      });
    }

    const answers = answerChunks
      .sort((a, b) => a.chunkIndex - b.chunkIndex)
      .flatMap((c) => c.answers);

    return projectParticipantHistoryForCaller({
      summary,
      questions,
      participant,
      answers,
      role: params.requesterRole,
      requesterParticipantId: params.requesterParticipantId,
    });
  }

  private async queryParticipantAnswerChunks(
    matchId: string,
    participantId: string,
  ): Promise<AnswerChunkRecord[]> {
    const compositeKey = `${matchId}#${participantId}`;
    const chunks: AnswerChunkRecord[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;

    do {
      const resp = await withTransientRetry(
        () =>
          this.client.send(
            new QueryCommand({
              TableName: this.tables.answersTable,
              KeyConditionExpression: 'matchParticipantKey = :pk',
              ExpressionAttributeValues: { ':pk': compositeKey },
              ScanIndexForward: true,
              ExclusiveStartKey: exclusiveStartKey,
            }),
          ),
        this.retryDefaults,
      );
      chunks.push(...((resp.Items ?? []) as AnswerChunkRecord[]));
      exclusiveStartKey = resp.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (exclusiveStartKey);

    return chunks;
  }

  /**
   * AP10: Admin full-match answer export using nimbus-participants -> 100-key BatchGetItem
   * without adding any extra GSI on nimbus-answers.
   */
  public async exportMatchAnswers(matchId: string): Promise<Readonly<Record<string, AnswerRecord[]>>> {
    validateSafeId(matchId, 'matchId');

    const participants: ParticipantSummaryRecord[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;

    do {
      const resp = await withTransientRetry(
        () =>
          this.client.send(
            new QueryCommand({
              TableName: this.tables.participantsTable,
              KeyConditionExpression: 'matchId = :m',
              ExpressionAttributeValues: { ':m': matchId },
              ExclusiveStartKey: exclusiveStartKey,
            }),
          ),
        this.retryDefaults,
      );
      participants.push(...((resp.Items ?? []) as ParticipantSummaryRecord[]));
      exclusiveStartKey = resp.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (exclusiveStartKey);

    const keys: Record<string, unknown>[] = [];
    for (const p of participants) {
      for (let idx = 0; idx < p.answerBundleCount; idx++) {
        keys.push({
          matchParticipantKey: `${matchId}#${p.participantId}`,
          chunkKey: `CHUNK#${idx.toString().padStart(6, '0')}`,
        });
      }
    }

    const chunks = await batchGetWithRetry<AnswerChunkRecord & Record<string, unknown>>(
      this.client,
      this.tables.answersTable,
      keys,
      this.batchRetryDefaults,
    );

    const grouped = new Map<string, AnswerChunkRecord[]>();
    for (const ch of chunks) {
      const list = grouped.get(ch.participantId) ?? [];
      list.push(ch);
      grouped.set(ch.participantId, list);
    }

    const exported: Record<string, AnswerRecord[]> = {};
    for (const [pid, pChunks] of grouped.entries()) {
      pChunks.sort((a, b) => a.chunkIndex - b.chunkIndex);
      exported[pid] = pChunks.flatMap((c) => c.answers);
    }
    return exported;
  }
}
