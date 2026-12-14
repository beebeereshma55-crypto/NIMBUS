import { z } from 'zod';

export const SafeIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{4,64}$/);
export const StudentIdSchema = z.string().trim().toUpperCase().regex(/^(?:\d{7}|[ONSR]\d{6})$/, 'Student ID must be 7 digits or O/N/S/R followed by 6 digits');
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

export const ADMIN_PASSWORD_MIN_LENGTH = 12;
export const ADMIN_PASSWORD_MAX_LENGTH = 128;

export const AdminLoginRequestSchema = z
  .object({
    password: z.string().min(1, 'Password is required').max(ADMIN_PASSWORD_MAX_LENGTH),
  })
  .strict();

export const AdminChangePasswordRequestSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required').max(ADMIN_PASSWORD_MAX_LENGTH),
    newPassword: z
      .string()
      .min(ADMIN_PASSWORD_MIN_LENGTH, 'New password must be at least 12 characters')
      .max(ADMIN_PASSWORD_MAX_LENGTH, 'New password must be at most 128 characters'),
    confirmPassword: z
      .string()
      .min(1, 'Please confirm your new password')
      .max(ADMIN_PASSWORD_MAX_LENGTH),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.newPassword !== val.confirmPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['confirmPassword'],
        message: 'New password and confirmation do not match',
      });
    }
    if (val.newPassword === val.currentPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['newPassword'],
        message: 'New password must be different from the current password',
      });
    }
  });

export const QuestionTypeSchema = z.enum(['MULTIPLE_CHOICE', 'EXACT_MATCH']);
export const ScoringProfileSchema = z.enum([
  'OFFICIAL_PDF',
  'ACCURACY_ONLY',
  'ACCURACY_PLUS_SPEED',
  'ACCURACY_NEGATIVE',
]);
export const ResultRevealPolicySchema = z.enum([
  'IMMEDIATE',
  'SCORE_ONLY',
  'AFTER_MATCH_END',
  'AFTER_ADMIN_PUBLISH',
  'WINNERS_ONLY',
]);

export const MatchQuestionSchema = z
  .object({
    questionId: SafeIdSchema,
    orderIndex: z.number().int().min(0).max(10_000),
    questionType: QuestionTypeSchema.default('MULTIPLE_CHOICE'),
    topic: z.string().trim().max(80).optional(),
    prompt: z.string().min(1).max(4_000),
    options: z
      .array(
        z.object({
          optionId: z.string().min(1).max(32),
          label: z.string().min(1).max(1_000),
        }),
      )
      .max(8)
      .default([]),
    correctOptionId: z.string().trim().min(1).max(256),
    acceptedAnswers: z.array(z.string().trim().min(1).max(256)).max(20).optional(),
    explanation: z.string().max(4_000).default(''),
    timeLimitSec: z.number().int().min(5).max(3600),
    basePoints: z.number().int().min(0).max(100_000),
  })
  .superRefine((q, ctx) => {
    if (q.questionType === 'MULTIPLE_CHOICE') {
      if (q.options.length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['options'],
          message: 'Multiple choice questions require between 2 and 8 options',
        });
      }
      if (!q.options.some((o) => o.optionId === q.correctOptionId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['correctOptionId'],
          message: 'correctOptionId must match one of the provided options',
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

export const UpsertQuestionPackSchema = z.object({
  packId: SafeIdSchema,
  title: z.string().trim().min(1).max(120),
  topic: z.string().trim().min(1).max(80).default('General'),
  questions: z.array(MatchQuestionSchema).min(1).max(500),
});

export const CreateMatchRequestSchema = z.object({
  requestId: SafeIdSchema,
  title: z.string().min(1).max(160),
  gameType: z.enum(['LIVE_QUIZ', 'TUG_OF_WAR']),
  mode: z.enum(['COMPETITION', 'CUSTOM']),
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
      jumbleQuestions: z.boolean().optional(),
      requireRosterVerification: z.boolean().optional(),
      usePermanentStudentRegistry: z.boolean().optional(),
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

export const JoinMatchRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(48),
  studentId: StudentIdSchema,
  teamId: z.enum(['A', 'B']).optional(),
});

export const RosterJoinMatchRequestSchema = z.object({
  displayName: z.string().trim().max(48).optional().default(''),
  studentId: RosterStudentIdSchema,
  teamId: z.enum(['A', 'B']).optional(),
});

export const ReconnectHttpRequestSchema = z.object({
  reconnectToken: z.string().min(16).max(256),
});

export const ParticipantMyResultsRequestSchema = z
  .object({
    reconnectToken: z.string().min(16).max(256).optional(),
    sessionToken: z.string().min(16).max(256).optional(),
    studentId: z.string().trim().max(32).optional(),
  })
  .refine((d) => Boolean(d.reconnectToken || d.sessionToken), {
    message: 'reconnectToken or sessionToken is required',
  });

export const RevokeSessionRequestSchema = z
  .object({
    sessionId: SafeIdSchema.optional(),
    participantId: SafeIdSchema.optional(),
  })
  .refine((d) => Boolean(d.sessionId || d.participantId), {
    message: 'Either sessionId or participantId must be provided',
  });

export const HostLifecycleCommandSchema = z.object({
  commandId: SafeIdSchema,
  command: z.enum([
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
  ]),
  expectedEventSeq: z.number().int().nonnegative().optional(),
  questionIndex: z.number().int().min(0).optional(),
  timeLimitSecOverride: z.number().int().min(5).max(3600).optional(),
  recoveryAction: z.enum(['RESUME_ROUND', 'CLOSE_ROUND_AND_CONTINUE', 'END_MATCH']).optional(),
  reason: z.string().max(300).optional(),
  resultRevealPolicy: ResultRevealPolicySchema.optional(),
});
