import { z } from 'zod';
import type { ServerReconnectSnapshot } from './ws';

/**
 * Pure browser-safe HTTP request schemas and API contracts matching `worker/src/protocol/http-schemas.ts`
 * and `worker/src/worker-entry.ts`. Never import Worker runtime or AWS SDK packages here.
 */

export const SafeIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{4,64}$/);
export const StudentIdSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^(?:\d{7}|[ONSR]\d{6})$/, 'Student ID must be 7 digits or O/N/S/R followed by 6 digits');
export const RosterStudentIdSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(
    /^(?:\d{7}|[ONSR]\d{6})$/,
    'Student ID must be 7 digits or O/N/S/R followed by 6 digits',
  );

export const AuthorizedRosterEntrySchema = z.object({
  studentId: RosterStudentIdSchema,
  fullName: z.string().trim().min(1).max(80),
  rollNumber: z.string().trim().max(24).optional(),
  branch: z.string().trim().max(32).optional(),
  section: z.string().trim().max(32).optional(),
});
export type AuthorizedRosterEntry = z.infer<typeof AuthorizedRosterEntrySchema>;

export const GameTypeSchema = z.enum(['LIVE_QUIZ', 'TUG_OF_WAR']);
export type GameType = z.infer<typeof GameTypeSchema>;

export const GameModeSchema = z.enum(['COMPETITION', 'CUSTOM']);
export type GameMode = z.infer<typeof GameModeSchema>;

export const MatchStatusSchema = z.enum([
  'CREATED',
  'LOBBY',
  'IN_PROGRESS',
  'PAUSED',
  'INTERRUPTED',
  'COMPLETED',
  'CANCELLED',
]);
export type MatchStatus = z.infer<typeof MatchStatusSchema>;

export const QuestionTypeSchema = z.enum(['MULTIPLE_CHOICE', 'EXACT_MATCH']);
export type QuestionType = z.infer<typeof QuestionTypeSchema>;

export const ScoringProfileSchema = z.enum([
  'OFFICIAL_PDF',
  'ACCURACY_ONLY',
  'ACCURACY_PLUS_SPEED',
  'ACCURACY_NEGATIVE',
]);
export type ScoringProfile = z.infer<typeof ScoringProfileSchema>;

export const ResultRevealPolicySchema = z.enum([
  'IMMEDIATE',
  'SCORE_ONLY',
  'AFTER_MATCH_END',
  'AFTER_ADMIN_PUBLISH',
  'WINNERS_ONLY',
]);
export type ResultRevealPolicy = z.infer<typeof ResultRevealPolicySchema>;

export const HostCommandNameSchema = z.enum([
  'OPEN_LOBBY',
  'START_MATCH',
  'NEXT_QUESTION',
  'CLOSE_QUESTION',
  'PAUSE_MATCH',
  'RESUME_MATCH',
  'INTERRUPT_MATCH',
  'RECOVER_MATCH',
  'END_MATCH',
  'CANCEL_MATCH',
  'PUBLISH_RESULTS',
]);
export type HostCommandName = z.infer<typeof HostCommandNameSchema>;

export const MatchQuestionSchema = z
  .object({
    questionId: SafeIdSchema,
    orderIndex: z.number().int().min(0).max(10_000),
    questionType: QuestionTypeSchema.optional(),
    topic: z.string().trim().max(80).optional(),
    prompt: z.string().min(1).max(4_000),
    options: z
      .array(
        z.object({
          optionId: z.string().min(1).max(32),
          label: z.string().min(1).max(1_000),
        }),
      )
      .max(8),
    correctOptionId: z.string().trim().min(1).max(256),
    acceptedAnswers: z.array(z.string().trim().min(1).max(256)).max(20).optional(),
    explanation: z.string().max(4_000).default(''),
    timeLimitSec: z.number().int().min(5).max(3600),
    basePoints: z.number().int().min(0).max(100_000),
  })
  .superRefine((q, ctx) => {
    const qType = q.questionType ?? 'MULTIPLE_CHOICE';
    if (qType === 'MULTIPLE_CHOICE') {
      if (q.options.length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['options'],
          message: 'Multiple choice questions require 2–8 options',
        });
      }
      if (!q.options.some((o) => o.optionId === q.correctOptionId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['correctOptionId'],
          message: 'correctOptionId must match one of the options',
        });
      }
    } else {
      const hasAccepted = (q.acceptedAnswers ?? []).some((a) => a.trim().length > 0);
      if (!hasAccepted && q.correctOptionId.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['acceptedAnswers'],
          message: 'Exact-match questions require at least one accepted answer',
        });
      }
    }
  });
export type MatchQuestionInput = z.infer<typeof MatchQuestionSchema>;

export const CreateMatchRequestSchema = z.object({
  requestId: SafeIdSchema,
  title: z.string().min(1).max(160),
  gameType: GameTypeSchema,
  mode: GameModeSchema,
  resultRevealPolicy: ResultRevealPolicySchema.default('AFTER_ADMIN_PUBLISH'),
  questions: z.array(MatchQuestionSchema).min(1).max(500),
  config: z
    .object({
      defaultRoundGraceMs: z.number().int().min(0).max(5000).optional(),
      reconnectTokenTtlMs: z.number().int().min(100).max(86_400_000).optional(),
      sessionTokenTtlMs: z.number().int().min(100).max(86_400_000).optional(),
      staleInterruptionThresholdMs: z.number().int().min(1_000).max(3_600_000).optional(),
      unauthHandshakeTimeoutMs: z.number().int().min(100).max(60_000).optional(),
      leaderboardCoalesceMs: z.number().int().min(0).max(10_000).optional(),
      maxArchiveAttempts: z.number().int().min(1).max(50).optional(),
      httpRateLimitMaxRequests: z.number().int().min(1).max(1_000).optional(),
      httpRateLimitWindowMs: z.number().int().min(100).max(300_000).optional(),
      officialTimeLimitSec: z.union([z.literal(60), z.literal(120)]).optional(),
      maxParticipants: z.number().int().min(1).max(2_000).optional(),
      questionDistributionMode: z.enum(['SHARED_SET', 'UNIQUE_PER_PLAYER']).optional(),
      requireRosterVerification: z.boolean().optional(),
      usePermanentStudentRegistry: z.boolean().optional(),
      jumbleQuestions: z.boolean().optional(),
      authorizedRoster: z.array(AuthorizedRosterEntrySchema).max(1_000).optional(),
      customConfig: z
        .object({
          scoringProfile: ScoringProfileSchema.optional(),
          negativeMarkingMilli: z.number().int().min(0).max(1_000_000).optional(),
          allowAnswerChange: z.boolean().optional(),
          allowCustomNavigation: z.boolean().optional(),
          wholeQuizTimerSec: z.number().int().min(10).max(14_400).optional(),
          maxParticipants: z.number().int().min(1).max(2_000).optional(),
        })
        .optional(),
    })
    .optional(),
});
export type CreateMatchRequest = z.infer<typeof CreateMatchRequestSchema>;

export const JoinMatchRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(48),
  studentId: StudentIdSchema,
  teamId: z.enum(['A', 'B']).optional(),
});
export type JoinMatchRequest = z.infer<typeof JoinMatchRequestSchema>;

export const RosterJoinMatchRequestSchema = z.object({
  displayName: z.string().trim().max(48).optional().default(''),
  studentId: RosterStudentIdSchema,
  teamId: z.enum(['A', 'B']).optional(),
});
export type RosterJoinMatchRequest = z.infer<typeof RosterJoinMatchRequestSchema>;

export const ReconnectHttpRequestSchema = z.object({
  reconnectToken: z.string().min(16).max(256),
});
export type ReconnectHttpRequest = z.infer<typeof ReconnectHttpRequestSchema>;

export const HostLifecycleCommandSchema = z.object({
  commandId: SafeIdSchema,
  command: HostCommandNameSchema,
  expectedEventSeq: z.number().int().nonnegative().optional(),
  questionIndex: z.number().int().min(0).optional(),
  timeLimitSecOverride: z.number().int().min(5).max(3600).optional(),
  recoveryAction: z.enum(['RESUME_ROUND', 'CLOSE_ROUND_AND_CONTINUE', 'END_MATCH']).optional(),
  reason: z.string().max(300).optional(),
  resultRevealPolicy: ResultRevealPolicySchema.optional(),
});
export type HostLifecycleCommandRequest = z.infer<typeof HostLifecycleCommandSchema>;

export interface WorkerHealthResponse {
  readonly ok: boolean;
  readonly service: string;
  readonly environment: string;
  readonly region: string;
}

export interface ApiErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
  };
}

export interface UniqueAllocationSummary {
  readonly teamASlotCounts: readonly number[];
  readonly teamBSlotCounts: readonly number[];
  readonly remainderRotationOffset: number;
  readonly balanced: boolean;
  readonly exactDivisible: boolean;
}

export interface AdminSessionResponse {
  readonly authenticated: boolean;
  readonly admin: {
    readonly adminId: string;
    readonly role: 'ADMIN';
    readonly issuedAtMs: number | null;
    readonly expiresAtMs: number;
    readonly sessionId: string | null;
  };
}

export const AdminLoginRequestSchema = z
  .object({
    password: z.string().min(1, 'Administrator password is required').max(128),
  })
  .strict();
export type AdminLoginRequest = z.infer<typeof AdminLoginRequestSchema>;

export const AdminChangePasswordRequestSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required').max(128),
    newPassword: z
      .string()
      .min(12, 'New password must be at least 12 characters long')
      .max(128, 'New password must be at most 128 characters long'),
    confirmPassword: z.string().min(1, 'Please confirm the new password').max(128),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.newPassword !== data.confirmPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['confirmPassword'],
        message: 'New password and confirmation do not match',
      });
    }
    if (data.newPassword === data.currentPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['newPassword'],
        message: 'New password must be different from the current password',
      });
    }
  });
export type AdminChangePasswordRequest = z.infer<typeof AdminChangePasswordRequestSchema>;

export interface AdminChangePasswordResponse {
  readonly ok: boolean;
  readonly passwordChanged: boolean;
  readonly sessionsInvalidated: boolean;
}

export interface MatchRosterStatusResponse {
  readonly required: boolean;
  readonly totalAuthorized: number;
  readonly verifiedCount: number;
  readonly branches: ReadonlyArray<{ readonly branch: string; readonly count: number; readonly verified: number }>;
}

export interface PublicMatchStatusResponse {
  readonly matchId: string;
  readonly title: string;
  readonly gameType: GameType;
  readonly mode: GameMode;
  readonly status: MatchStatus;
  readonly questionCount: number;
  readonly questionDistributionMode?: 'SHARED_SET' | 'UNIQUE_PER_PLAYER';
  readonly uniqueAllocationSummary?: UniqueAllocationSummary;
  readonly rosterVerificationRequired?: boolean;
  readonly usePermanentStudentRegistry?: boolean;
  readonly jumbleQuestions?: boolean;
  readonly timerMode?: 'PER_QUESTION' | 'WHOLE_QUIZ';
  readonly scoringProfile?: ScoringProfile;
  readonly maxParticipants?: number;
  readonly resultsPublished: boolean;
  readonly resultRevealPolicy: ResultRevealPolicy;
  /** Optional server-advertised Custom Mode flags (populated only when returned by Worker). */
  readonly allowAnswerChange?: boolean;
  readonly customConfig?: {
    readonly allowAnswerChange?: boolean;
    readonly allowCustomNavigation?: boolean;
    readonly wholeQuizTimerSec?: number | null;
    readonly scoringProfile?: ScoringProfile;
    readonly negativeMarkingMilli?: number;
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

export interface JoinMatchResponse {
  readonly matchId: string;
  readonly participantId: string;
  readonly displayName?: string;
  readonly sessionId: string;
  readonly teamId: 'A' | 'B' | null;
  readonly sessionToken: string;
  readonly reconnectToken: string;
  readonly reconnectTokenExpiresAtMs: number;
}

/**
 * Exact HTTP response returned by `POST /api/matches/:matchId/reconnect`
 * (`worker/src/durable-objects/game-room.ts#reconnectWithToken`).
 */
export interface ReconnectMatchResponse {
  readonly matchId: string;
  readonly sessionId: string;
  readonly role: 'HOST' | 'PLAYER';
  readonly principalId: string;
  readonly sessionToken: string;
  readonly reconnectToken: string;
  readonly reconnectTokenExpiresAtMs: number;
  readonly snapshot: ServerReconnectSnapshot;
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
  readonly uniqueAllocationSummary?: UniqueAllocationSummary;
  readonly rosterVerificationRequired?: boolean;
  readonly usePermanentStudentRegistry?: boolean;
  readonly jumbleQuestions?: boolean;
  readonly timerMode?: 'PER_QUESTION' | 'WHOLE_QUIZ';
  readonly scoringProfile?: ScoringProfile;
  readonly maxParticipants?: number;
  readonly interruptedReason: string | null;
  readonly matchDeadlineAtMs?: number | null;
  readonly matchRemainingMsOnPause?: number | null;
  readonly tugState?: TugLiveStateView;
  readonly activeRound: {
    readonly questionIndex: number;
    readonly questionId: string;
    readonly roundStatus: 'PENDING' | 'ACTIVE' | 'CLOSED';
    readonly startedAtMs: number | null;
    readonly deadlineAtMs: number | null;
    readonly remainingMsOnPause: number | null;
    readonly roundVersion: number;
  } | null;
  readonly serverNowMs: number;
}


export interface LocalQuestionPack {
  readonly packId: string;
  readonly title: string;
  readonly topic: string;
  readonly updatedAtIso: string;
  readonly questions: readonly MatchQuestionInput[];
}

export interface ArchiveOutboxRecord {
  readonly id: number;
  readonly status: 'PENDING' | 'RETRY_PENDING' | 'COMPLETED' | 'PERMANENT_FAILURE';
  readonly attempts: number;
  readonly archive_digest: string;
  readonly last_error_code: string | null;
  readonly next_retry_at_ms: number | null;
  readonly completed_at_ms: number | null;
  readonly publish_sync_status: 'NONE' | 'PENDING' | 'RETRY_PENDING' | 'COMPLETED' | 'PERMANENT_FAILURE';
  readonly publish_sync_attempts: number;
  readonly publish_next_retry_at_ms: number | null;
}

export interface ArchiveStatusResponse {
  readonly outbox: ArchiveOutboxRecord | null;
}

export interface RevokeSessionRequest {
  readonly sessionId?: string;
  readonly participantId?: string;
}

export interface RevokeSessionResponse {
  readonly revokedCount: number;
}

export interface AdminMatchResultsResponse {
  readonly engine: EngineSnapshotView;
  readonly leaderboard: readonly import('./ws').LeaderboardEntry[];
  readonly outbox: ArchiveOutboxRecord | null;
  readonly questions: readonly {
    readonly questionIndex: number;
    readonly questionId: string;
    readonly questionType: QuestionType;
    readonly topic: string | null;
    readonly prompt: string;
    readonly timeLimitSec: number;
    readonly basePoints: number;
    readonly answeredCount?: number;
    readonly correctCount?: number;
    readonly wrongCount?: number;
    readonly avgDurationMs?: number | null;
  }[];
}

export interface AdminParticipantView {
  readonly participantId: string;
  readonly studentId: string;
  readonly displayName: string;
  readonly rollNumber: string | null;
  readonly branch: string | null;
  readonly section: string | null;
  readonly teamId: 'A' | 'B' | null;
  readonly joinedAtMs: number;
  readonly scoreMilli: number;
  readonly totalAnswerTimeMs: number;
  readonly correctCount: number;
  readonly wrongCount: number;
  readonly unansweredCount: number;
  readonly tabSwitchCount: number;
  readonly connectionStatus: 'CONNECTED' | 'DISCONNECTED' | 'REVOKED';
  readonly removed: boolean;
  readonly lastSeenAtMs: number | null;
}

export interface RejectedJoinAttemptView {
  readonly attemptId: number;
  readonly studentId: string | null;
  readonly displayName: string | null;
  readonly reasonCode: string;
  readonly message: string;
  readonly attemptedAtMs: number;
}

export interface AdminParticipantsResponse {
  readonly matchId: string;
  readonly gameType: GameType;
  readonly status: MatchStatus;
  readonly maxParticipants: number;
  readonly summary: {
    readonly total: number;
    readonly connected: number;
    readonly disconnected: number;
    readonly revoked: number;
    readonly teamACount: number;
    readonly teamBCount: number;
    readonly rejectedAttempts: number;
  };
  readonly participants: readonly AdminParticipantView[];
  readonly rejectedJoinAttempts: readonly RejectedJoinAttemptView[];
}

export interface DeleteMatchResponse {
  readonly deleted: boolean;
  readonly matchId: string;
  readonly previousStatus: MatchStatus;
}

export interface StudentRegistryRecord {
  readonly studentId: string;
  readonly fullName: string;
  readonly rollNumber?: string;
  readonly branch?: string;
  readonly section?: string;
  readonly isActive: boolean;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface StudentSearchResponse {
  readonly students: readonly StudentRegistryRecord[];
  readonly total?: number;
  readonly activeTotal?: number;
  readonly branches?: readonly string[];
  readonly sections?: readonly string[];
}

export interface ParticipantReviewItem {
  readonly questionIndex: number;
  readonly questionId: string;
  readonly questionType: QuestionType;
  readonly prompt: string;
  readonly options: readonly { readonly optionId: string; readonly label: string }[];
  readonly selectedOptionId: string | null;
  readonly answerDurationMs: number | null;
  readonly isCorrect?: boolean;
  readonly scoreDeltaMilli?: number;
  readonly correctOptionId?: string;
  readonly acceptedAnswers?: readonly string[];
  readonly explanation?: string;
}

export interface ParticipantMyResultsResponse {
  readonly matchId: string;
  readonly title: string;
  readonly gameType: GameType;
  readonly mode: GameMode;
  readonly status: MatchStatus;
  readonly resultRevealPolicy: ResultRevealPolicy;
  readonly resultsPublished: boolean;
  readonly revealed: boolean;
  readonly answersRevealed: boolean;
  readonly myResult: (import('./ws').PublicParticipant & {
    readonly rank: number | null;
    readonly totalParticipants: number;
  }) | null;
  readonly winners: readonly import('./ws').LeaderboardEntry[];
  readonly tugState?: TugLiveStateView;
  readonly review: readonly ParticipantReviewItem[];
}

