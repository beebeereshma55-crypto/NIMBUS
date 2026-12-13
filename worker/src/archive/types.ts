export type GameType = 'LIVE_QUIZ' | 'TUG_OF_WAR';
export type GameMode = 'COMPETITION' | 'CUSTOM';
export type ResultRevealPolicy =
  | 'IMMEDIATE'
  | 'SCORE_ONLY'
  | 'AFTER_MATCH_END'
  | 'AFTER_ADMIN_PUBLISH'
  | 'WINNERS_ONLY';
export type QuestionType = 'MULTIPLE_CHOICE' | 'EXACT_MATCH';
export type ScoringProfile =
  | 'OFFICIAL_PDF'
  | 'ACCURACY_ONLY'
  | 'ACCURACY_PLUS_SPEED'
  | 'ACCURACY_NEGATIVE';
export type ArchiveStatus = 'IN_PROGRESS' | 'RETRY_PENDING' | 'COMPLETED';
export type WinnerTeamId = 'A' | 'B' | 'TIE';
export type TieBreakOutcome = 'HIGHER_SCORE' | 'LOWER_AGGREGATE_TIME' | 'EXACT_TIE';
export type CallerRole = 'ADMIN' | 'STUDENT';

export interface TugOfWarTeamSummary {
  readonly teamId: 'A' | 'B';
  readonly teamName: string;
  readonly playerCount: number;
  readonly scoreMilli: number;
  readonly totalAnswerTimeMs: number;
}

export interface TugOfWarOutcome {
  readonly teams: {
    readonly A: TugOfWarTeamSummary;
    readonly B: TugOfWarTeamSummary;
  };
  readonly winnerTeamId: WinnerTeamId;
  readonly tieBreakOutcome: TieBreakOutcome;
  readonly ropeFinalPosition: number;
}

export interface MatchSummaryInput {
  readonly matchId: string;
  readonly title: string;
  readonly gameType: GameType;
  readonly mode: GameMode;
  readonly tugOfWarOutcome?: TugOfWarOutcome;
  readonly winnerTeamId?: WinnerTeamId;
  readonly resultRevealPolicy: ResultRevealPolicy;
  readonly resultsPublished: boolean;
  readonly resultsPublishedAt?: string;
  readonly publishedVersion: number;
  readonly questionCount: number;
  readonly createdByAdminId: string;
  readonly createdAt: string;
  readonly completedAt: string;
}

export interface MatchSummaryRecord extends MatchSummaryInput {
  readonly recordType: 'SUMMARY';
  readonly archiveScope: 'MATCH_SUMMARY';
  readonly snapshotChunkCount: number;
  readonly participantCount: number;
  readonly answerBundleCount: number;
  readonly archiveDigest: string;
  readonly archiveStatus: ArchiveStatus;
  readonly archiveAttempt: number;
  readonly archiveWorkerId: string;
  readonly archiveLeaseExpiresAt: number;
  readonly archivedAt?: string;
  readonly lastErrorCode?: string;
  readonly lastErrorMessage?: string;
  readonly lastFailedAt?: string;
}

export interface QuestionOptionItem {
  readonly optionId: string;
  readonly label: string;
}

export interface QuestionSnapshotItem {
  readonly questionId: string;
  readonly orderIndex: number;
  readonly questionType?: QuestionType;
  readonly topic?: string;
  readonly prompt: string;
  readonly options: readonly QuestionOptionItem[];
  readonly correctOptionId: string;
  readonly acceptedAnswers?: readonly string[];
  readonly explanation: string;
  readonly timeLimitSec: number;
  readonly basePoints: number;
}

export interface QuestionSnapshotChunkRecord {
  readonly matchId: string;
  readonly recordType: string; // SNAPSHOT#000000
  readonly chunkIndex: number;
  readonly totalChunks: number;
  readonly questionStartIndex: number;
  readonly questionEndIndex: number;
  readonly chunkDigest: string;
  readonly questions: readonly QuestionSnapshotItem[];
}

export interface ParticipantSummaryInput {
  readonly matchId: string;
  readonly participantId: string;
  readonly displayName: string;
  readonly studentId?: string;
  readonly teamId?: 'A' | 'B';
  readonly scoreMilli: number;
  readonly totalAnswerTimeMs: number;
  readonly correctCount: number;
  readonly wrongCount: number;
  readonly unansweredCount: number;
  readonly visibilityChangeCount: number;
  readonly joinedAt: string;
  readonly finishedAt: string;
  readonly matchCompletedAt: string;
}

export interface ParticipantSummaryRecord extends ParticipantSummaryInput {
  readonly negScoreMilli: number;
  readonly answerBundleCount: number;
}

export interface AnswerRecord {
  readonly questionId: string;
  readonly questionOrder: number;
  readonly selectedOptionId: string | null;
  readonly isCorrect: boolean;
  readonly scoreDeltaMilli: number;
  readonly answerDurationMs: number;
  readonly submittedAt: string;
  readonly idempotencyKey?: string;
}

export interface AnswerChunkRecord {
  readonly matchParticipantKey: string; // "${matchId}#${participantId}"
  readonly chunkKey: string; // CHUNK#000000
  readonly matchId: string;
  readonly participantId: string;
  readonly chunkIndex: number;
  readonly totalChunks: number;
  readonly answerCount: number;
  readonly payloadBytes: number;
  readonly chunkDigest: string;
  readonly matchCompletedAt: string;
  readonly answers: readonly AnswerRecord[];
}

export interface ArchiveMatchInput {
  readonly summary: MatchSummaryInput;
  readonly questions: readonly QuestionSnapshotItem[];
  readonly participants: readonly ParticipantSummaryInput[];
  readonly answersByParticipantId: Readonly<Record<string, readonly AnswerRecord[]>>;
  readonly workerId: string;
}

export interface BatchWriteStats {
  readonly batchesSent: number;
  readonly retryCalls: number;
  readonly unprocessedRetriedItems: number;
}

export interface ArchiveMatchResult {
  readonly status: 'ARCHIVED' | 'NOOP_ALREADY_COMPLETED';
  readonly attempt: number;
  readonly archiveDigest: string;
  readonly snapshotChunkCount: number;
  readonly participantCount: number;
  readonly answerBundleCount: number;
  readonly batchWriteCalls: number;
  readonly snapshotStats?: BatchWriteStats;
  readonly participantStats?: BatchWriteStats;
  readonly answerStats?: BatchWriteStats;
}

export interface LeaderboardEntry {
  readonly matchId: string;
  readonly participantId: string;
  readonly displayName: string;
  readonly teamId?: 'A' | 'B';
  readonly scoreMilli: number;
  readonly totalAnswerTimeMs: number;
  readonly correctCount: number;
  readonly wrongCount: number;
  readonly unansweredCount: number;
  readonly answerBundleCount: number;
  readonly rank: number;
}

export interface RankCursorState {
  readonly seenCount: number;
  readonly lastScoreMilli?: number;
  readonly lastTotalAnswerTimeMs?: number;
  readonly lastRank: number;
}

export interface LeaderboardPageResult {
  readonly items: readonly LeaderboardEntry[];
  readonly lastEvaluatedKey?: Record<string, unknown>;
  readonly rankState: RankCursorState;
}

export interface RecentMatchesPageResult {
  readonly items: readonly Partial<MatchSummaryRecord>[];
  readonly lastEvaluatedKey?: Record<string, unknown>;
}

export interface ParticipantHistoryDto {
  readonly resultsPublished: boolean;
  readonly resultRevealPolicy: ResultRevealPolicy;
  readonly questions: readonly (Omit<QuestionSnapshotItem, 'correctOptionId' | 'explanation'> & {
    readonly correctOptionId?: string;
    readonly explanation?: string;
  })[];
  readonly participant: {
    readonly participantId: string;
    readonly displayName: string;
    readonly studentId?: string;
    readonly teamId?: 'A' | 'B';
    readonly scoreMilli: number | null;
    readonly totalAnswerTimeMs: number | null;
  };
  readonly answers: readonly (Omit<AnswerRecord, 'isCorrect' | 'scoreDeltaMilli'> & {
    readonly isCorrect?: boolean;
    readonly scoreDeltaMilli?: number;
  })[];
  readonly answersBlockedReason: 'ANSWERS_HIDDEN_BY_POLICY' | null;
}

export interface AdminParticipantHistoryResult {
  readonly summary: MatchSummaryRecord;
  readonly questions: readonly QuestionSnapshotItem[];
  readonly participant: ParticipantSummaryRecord;
  readonly answers: readonly AnswerRecord[];
}
