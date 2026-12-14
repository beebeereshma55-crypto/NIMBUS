import type {
  GameMode,
  GameType,
  QuestionType,
  ResultRevealPolicy,
  ScoringProfile,
} from '../archive/types';

export type MatchStatus =
  | 'CREATED'
  | 'LOBBY'
  | 'IN_PROGRESS'
  | 'PAUSED'
  | 'INTERRUPTED'
  | 'COMPLETED'
  | 'CANCELLED';

export type ActiveMatchStatus =
  | 'CREATED'
  | 'LOBBY'
  | 'IN_PROGRESS'
  | 'PAUSED'
  | 'INTERRUPTED';

export type RoundStatus = 'PENDING' | 'ACTIVE' | 'CLOSED';
export type SessionRole = 'HOST' | 'PLAYER';

export const ACTIVE_MATCH_STATUSES: ReadonlySet<MatchStatus> = new Set([
  'CREATED',
  'LOBBY',
  'IN_PROGRESS',
  'PAUSED',
  'INTERRUPTED',
]);

export interface MatchQuestionInput {
  readonly questionId: string;
  readonly orderIndex: number;
  readonly questionType?: QuestionType;
  readonly topic?: string;
  readonly prompt: string;
  readonly options: readonly { readonly optionId: string; readonly label: string }[];
  readonly correctOptionId: string;
  readonly acceptedAnswers?: readonly string[];
  readonly explanation: string;
  readonly timeLimitSec: number;
  readonly basePoints: number;
}

export interface RosterEntryInput {
  readonly studentId: string;
  readonly fullName: string;
  readonly rollNumber?: string;
  readonly branch?: string;
  readonly section?: string;
}

export interface CreateMatchPayload {
  readonly requestId: string;
  readonly title: string;
  readonly gameType: GameType;
  readonly mode: GameMode;
  readonly resultRevealPolicy: ResultRevealPolicy;
  readonly questions: readonly MatchQuestionInput[];
  readonly config?: {
    readonly defaultRoundGraceMs?: number;
    readonly reconnectTokenTtlMs?: number;
    readonly sessionTokenTtlMs?: number;
    readonly staleInterruptionThresholdMs?: number;
    readonly unauthHandshakeTimeoutMs?: number;
    readonly leaderboardCoalesceMs?: number;
    readonly maxArchiveAttempts?: number;
    readonly httpRateLimitMaxRequests?: number;
    readonly httpRateLimitWindowMs?: number;
    readonly officialTimeLimitSec?: 60 | 120;
    readonly maxParticipants?: number;
    readonly questionDistributionMode?: 'SHARED_SET' | 'UNIQUE_PER_PLAYER';
    readonly jumbleQuestions?: boolean;
    readonly requireRosterVerification?: boolean;
    readonly usePermanentStudentRegistry?: boolean;
    readonly authorizedRoster?: readonly RosterEntryInput[];
    readonly customConfig?: {
      readonly scoringProfile?: ScoringProfile;
      readonly negativeMarkingMilli?: number;
      readonly allowAnswerChange?: boolean;
      readonly allowCustomNavigation?: boolean;
      readonly wholeQuizTimerSec?: number;
      readonly maxParticipants?: number;
    };
  };
}

export interface CoordinatorMatchSummary {
  readonly matchId: string;
  readonly title: string;
  readonly status: MatchStatus;
  readonly createdByAdminId: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly endedAtMs: number | null;
}

export interface PublicParticipantView {
  readonly participantId: string;
  readonly displayName: string;
  readonly teamId: 'A' | 'B' | null;
  readonly scoreMilli: number | null;
  readonly totalAnswerTimeMs: number | null;
  readonly correctCount: number | null;
  readonly wrongCount: number | null;
  readonly unansweredCount: number | null;
  readonly connected: boolean;
}

export interface AdminParticipantView extends PublicParticipantView {
  readonly studentId: string;
  readonly rollNumber: string | null;
  readonly branch: string | null;
  readonly section: string | null;
  readonly ready: boolean;
  readonly visibilityChangeCount: number;
  readonly joinedAtMs: number;
  readonly disconnectedAtMs: number | null;
  readonly revoked: boolean;
  readonly removed: boolean;
  readonly removed: boolean;
}

export interface RejectedJoinAttemptView {
  readonly attemptId: number;
  readonly studentId: string;
  readonly displayName: string;
  readonly teamId: string | null;
  readonly reasonCode: string;
  readonly message: string;
  readonly attemptedAtMs: number;
}

export interface PublicQuestionView {
  readonly questionIndex: number;
  readonly questionId: string;
  readonly questionType?: QuestionType;
  readonly topic?: string;
  readonly prompt: string;
  options: { optionId: string; label: string }[];
  readonly timeLimitSec: number;
  readonly basePoints: number;
}

export interface WebSocketSessionAttachment {
  readonly connectionId: string;
  readonly sessionId: string;
  readonly role: SessionRole;
  readonly principalId: string;
  readonly matchId: string;
  readonly authenticated: boolean;
  readonly connectedAtMs: number;
  readonly authDeadlineMs?: number;
}

export interface EngineSnapshotView {
  readonly matchId: string;
  readonly title: string;
  readonly gameType: GameType;
  readonly mode: GameMode;
  readonly status: MatchStatus;
  readonly resultRevealPolicy: ResultRevealPolicy;
  readonly resultsPublished: boolean;
  readonly publishedVersion: number;
  readonly eventSeq: number;
  readonly currentQuestionIndex: number;
  readonly questionCount: number;
  readonly questionDistributionMode?: 'SHARED_SET' | 'UNIQUE_PER_PLAYER';
  readonly jumbleQuestions?: boolean;
  readonly timerMode?: 'PER_QUESTION' | 'WHOLE_QUIZ';
  readonly scoringProfile?: ScoringProfile;
  readonly maxParticipants?: number;
  readonly uniqueAllocationSummary?: {
    readonly teamASlotCounts: readonly number[];
    readonly teamBSlotCounts: readonly number[];
    readonly remainderRotationOffset: number;
    readonly balanced: boolean;
    readonly exactDivisible: boolean;
  };
  readonly rosterVerificationRequired?: boolean;
  readonly usePermanentStudentRegistry?: boolean;
  readonly interruptedReason: string | null;
  readonly matchDeadlineAtMs?: number | null;
  readonly matchRemainingMsOnPause?: number | null;
  readonly allowAnswerChange?: boolean;
  readonly tugState?: TugLiveStateView;
  readonly activeRound: {
    readonly questionIndex: number;
    readonly questionId: string;
    readonly roundStatus: RoundStatus;
    readonly startedAtMs: number | null;
    readonly deadlineAtMs: number | null;
    readonly remainingMsOnPause: number | null;
    readonly roundVersion: number;
  } | null;
  readonly serverNowMs: number;
}

export interface TugTeamProgressView {
  readonly teamId: 'A' | 'B';
  readonly playerCount: number;
  readonly finishedCount: number;
  readonly totalScoreMilli: number;
  readonly aggregateAnswerTimeMs: number;
  readonly totalCorrect: number;
  readonly totalWrong: number;
  readonly totalUnanswered: number;
  readonly stepsCompleted: number;
}

export interface TugLiveStateView {
  readonly teams: {
    readonly A: TugTeamProgressView;
    readonly B: TugTeamProgressView;
  };
  readonly leadingTeamId: 'A' | 'B' | 'TIE';
  readonly ropePosition: number;
  readonly ropeRange: {
    readonly min: number;
    readonly center: number;
    readonly max: number;
  };
}
