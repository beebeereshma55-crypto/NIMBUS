import { z } from 'zod';

export const SafeIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{4,64}$/);
export const StudentIdSchema = z.string().regex(/^\d{7}$/, 'studentId must be exactly 7 numeric digits');

export const MatchQuestionSchema = z.object({
  questionId: SafeIdSchema,
  orderIndex: z.number().int().min(0).max(10_000),
  prompt: z.string().min(1).max(4_000),
  options: z
    .array(
      z.object({
        optionId: z.string().min(1).max(32),
        label: z.string().min(1).max(1_000),
      }),
    )
    .min(2)
    .max(8),
  correctOptionId: z.string().min(1).max(32),
  explanation: z.string().max(4_000).default(''),
  timeLimitSec: z.number().int().min(5).max(3600),
  basePoints: z.number().int().min(0).max(100_000),
});

export const CreateMatchRequestSchema = z.object({
  requestId: SafeIdSchema,
  title: z.string().min(1).max(160),
  gameType: z.enum(['LIVE_QUIZ', 'TUG_OF_WAR']),
  mode: z.enum(['COMPETITION', 'CUSTOM']),
  resultRevealPolicy: z
    .enum(['IMMEDIATE', 'SCORE_ONLY', 'AFTER_MATCH_END', 'AFTER_ADMIN_PUBLISH'])
    .default('AFTER_ADMIN_PUBLISH'),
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
      customConfig: z
        .object({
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

export const ReconnectHttpRequestSchema = z.object({
  reconnectToken: z.string().min(16).max(256),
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
  resultRevealPolicy: z
    .enum(['IMMEDIATE', 'SCORE_ONLY', 'AFTER_MATCH_END', 'AFTER_ADMIN_PUBLISH'])
    .optional(),
});
