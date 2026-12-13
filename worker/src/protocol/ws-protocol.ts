import { z } from 'zod';
import { SafeIdSchema } from './http-schemas';

export const WS_PROTOCOL_VERSION = '1.0' as const;
export const MAX_WS_MESSAGE_BYTES = 16 * 1024; // 16 KB max per inbound frame

const BaseEnvelopeFields = {
  protocolVersion: z.literal(WS_PROTOCOL_VERSION),
  messageId: SafeIdSchema,
  matchId: SafeIdSchema,
};

export const HostCommandTypeSchema = z.enum([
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

// ============================
// Client -> Server Messages
// ============================

export const ClientAuthHelloSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('auth.hello'),
  sessionToken: z.string().min(16).max(256).optional(),
  reconnectToken: z.string().min(16).max(256).optional(),
});

export const ClientPlayerReadySchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('player.ready'),
  ready: z.boolean().default(true),
});

export const ClientPlayerAnswerSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('player.answer'),
  questionId: SafeIdSchema,
  selectedOptionId: z.string().trim().min(1).max(256),
  idempotencyKey: SafeIdSchema,
});

export const ClientPlayerVisibilitySchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('player.visibility'),
  state: z.enum(['HIDDEN', 'VISIBLE']),
});

export const ClientHostCommandSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('host.command'),
  commandId: SafeIdSchema,
  command: HostCommandTypeSchema,
  expectedEventSeq: z.number().int().nonnegative().optional(),
  questionIndex: z.number().int().min(0).optional(),
  timeLimitSecOverride: z.number().int().min(5).max(3600).optional(),
  recoveryAction: z.enum(['RESUME_ROUND', 'CLOSE_ROUND_AND_CONTINUE', 'END_MATCH']).optional(),
  reason: z.string().max(300).optional(),
  resultRevealPolicy: z
    .enum(['IMMEDIATE', 'SCORE_ONLY', 'AFTER_MATCH_END', 'AFTER_ADMIN_PUBLISH', 'WINNERS_ONLY'])
    .optional(),
});

export const ClientPingSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('ping'),
  clientSentAtMs: z.number().int().nonnegative().optional(),
});

export const ClientWsMessageSchema = z.discriminatedUnion('type', [
  ClientAuthHelloSchema,
  ClientPlayerReadySchema,
  ClientPlayerAnswerSchema,
  ClientPlayerVisibilitySchema,
  ClientHostCommandSchema,
  ClientPingSchema,
]);

export type ClientWsMessage = z.infer<typeof ClientWsMessageSchema>;

// ============================
// Server -> Client Messages
// ============================

export const PublicParticipantSchema = z.object({
  participantId: SafeIdSchema,
  displayName: z.string(),
  teamId: z.enum(['A', 'B']).nullable(),
  scoreMilli: z.number().int().nullable(),
  totalAnswerTimeMs: z.number().int().nonnegative().nullable(),
  correctCount: z.number().int().nonnegative().nullable(),
  wrongCount: z.number().int().nonnegative().nullable(),
  unansweredCount: z.number().int().nonnegative().nullable(),
  connected: z.boolean(),
});

export const PublicQuestionSchema = z.object({
  questionIndex: z.number().int().nonnegative(),
  questionId: SafeIdSchema,
  questionType: z.enum(['MULTIPLE_CHOICE', 'EXACT_MATCH']).optional(),
  topic: z.string().optional(),
  prompt: z.string(),
  options: z.array(
    z.object({
      optionId: z.string(),
      label: z.string(),
    }),
  ),
  timeLimitSec: z.number().int().positive(),
  basePoints: z.number().int().nonnegative(),
});

export const ServerConnectionAckSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('connection.ack'),
  eventSeq: z.number().int().nonnegative(),
  sessionId: SafeIdSchema,
  role: z.enum(['HOST', 'PLAYER']),
  principalId: SafeIdSchema,
  serverNowMs: z.number().int().nonnegative(),
});

export const ServerAuthValidatedSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('auth.validated'),
  eventSeq: z.number().int().nonnegative(),
  sessionId: SafeIdSchema,
  role: z.enum(['HOST', 'PLAYER']),
  principalId: SafeIdSchema,
  reconnectToken: z.string(),
  reconnectTokenExpiresAtMs: z.number().int().nonnegative(),
  serverNowMs: z.number().int().nonnegative(),
});

export const ServerLobbySnapshotSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('lobby.snapshot'),
  eventSeq: z.number().int().nonnegative(),
  status: z.enum(['CREATED', 'LOBBY', 'IN_PROGRESS', 'PAUSED', 'INTERRUPTED', 'COMPLETED', 'CANCELLED']),
  participants: z.array(PublicParticipantSchema),
});

export const ServerPlayerJoinedSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('player.joined'),
  eventSeq: z.number().int().nonnegative(),
  participant: PublicParticipantSchema,
});

export const ServerPlayerDisconnectedSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('player.disconnected'),
  eventSeq: z.number().int().nonnegative(),
  participantId: SafeIdSchema,
  disconnectedAtMs: z.number().int().nonnegative(),
});

export const TugTeamProgressSchema = z.object({
  teamId: z.enum(['A', 'B']),
  playerCount: z.number().int().nonnegative(),
  finishedCount: z.number().int().nonnegative(),
  totalScoreMilli: z.number().int().nonnegative(),
  aggregateAnswerTimeMs: z.number().int().nonnegative(),
  totalCorrect: z.number().int().nonnegative(),
  totalWrong: z.number().int().nonnegative(),
  totalUnanswered: z.number().int().nonnegative(),
  stepsCompleted: z.number().int().nonnegative(),
});

export const TugLiveStateSchema = z.object({
  teams: z.object({
    A: TugTeamProgressSchema,
    B: TugTeamProgressSchema,
  }),
  leadingTeamId: z.enum(['A', 'B', 'TIE']),
  ropePosition: z.number().int().min(-100).max(100),
  ropeRange: z.object({
    min: z.number().int(),
    center: z.number().int(),
    max: z.number().int(),
  }),
});

export const ServerMatchStateSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('match.state'),
  eventSeq: z.number().int().nonnegative(),
  status: z.enum(['CREATED', 'LOBBY', 'IN_PROGRESS', 'PAUSED', 'INTERRUPTED', 'COMPLETED', 'CANCELLED']),
  currentQuestionIndex: z.number().int(),
  interruptedReason: z.string().nullable(),
  resultsPublished: z.boolean(),
  tugState: TugLiveStateSchema.optional(),
  serverNowMs: z.number().int().nonnegative(),
});

export const ServerQuestionDeliveredSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('question.delivered'),
  eventSeq: z.number().int().nonnegative(),
  question: PublicQuestionSchema,
  startedAtMs: z.number().int().nonnegative(),
  deadlineAtMs: z.number().int().nonnegative(),
  serverNowMs: z.number().int().nonnegative(),
});

export const ServerAnswerAcceptedSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('answer.accepted'),
  eventSeq: z.number().int().nonnegative(),
  participantId: SafeIdSchema,
  questionId: SafeIdSchema,
  selectedOptionId: z.string(),
  idempotencyKey: SafeIdSchema,
  acceptedAtMs: z.number().int().nonnegative(),
  answerDurationMs: z.number().int().nonnegative(),
  duplicate: z.boolean(),
  isCorrect: z.boolean().optional(),
  scoreDeltaMilli: z.number().int().optional(),
  nextQuestion: PublicQuestionSchema.nullable().optional(),
  participantCompleted: z.boolean().optional(),
});

export const ServerAnswerRejectedSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('answer.rejected'),
  eventSeq: z.number().int().nonnegative(),
  questionId: SafeIdSchema,
  idempotencyKey: SafeIdSchema.optional(),
  reasonCode: z.string(),
  message: z.string(),
});

export const ServerTimerSyncSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('timer.sync'),
  eventSeq: z.number().int().nonnegative(),
  questionIndex: z.number().int(),
  questionId: SafeIdSchema,
  roundStatus: z.enum(['PENDING', 'ACTIVE', 'CLOSED']),
  deadlineAtMs: z.number().int().nullable(),
  remainingMs: z.number().int().nonnegative(),
  serverNowMs: z.number().int().nonnegative(),
});

export const ServerLeaderboardUpdatedSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('leaderboard.updated'),
  eventSeq: z.number().int().nonnegative(),
  entries: z.array(
    PublicParticipantSchema.extend({
      rank: z.number().int().positive(),
    }),
  ),
  tugState: TugLiveStateSchema.optional(),
});

export const ServerReconnectSnapshotSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('reconnect.snapshot'),
  eventSeq: z.number().int().nonnegative(),
  role: z.enum(['HOST', 'PLAYER']),
  principalId: SafeIdSchema,
  matchStatus: z.enum(['CREATED', 'LOBBY', 'IN_PROGRESS', 'PAUSED', 'INTERRUPTED', 'COMPLETED', 'CANCELLED']),
  interruptedReason: z.string().nullable(),
  resultsPublished: z.boolean(),
  currentQuestion: PublicQuestionSchema.nullable(),
  activeRound: z
    .object({
      questionIndex: z.number().int(),
      questionId: SafeIdSchema,
      roundStatus: z.enum(['PENDING', 'ACTIVE', 'CLOSED']),
      startedAtMs: z.number().int().nullable(),
      deadlineAtMs: z.number().int().nullable(),
      remainingMs: z.number().int().nonnegative(),
    })
    .nullable(),
  myParticipant: PublicParticipantSchema.nullable(),
  myAcceptedAnswerForActiveRound: z
    .object({
      questionId: SafeIdSchema,
      selectedOptionId: z.string(),
      acceptedAtMs: z.number().int().nonnegative(),
      answerDurationMs: z.number().int().nonnegative(),
      isCorrect: z.boolean().optional(),
      scoreDeltaMilli: z.number().int().optional(),
    })
    .nullable(),
  leaderboard: z.array(
    PublicParticipantSchema.extend({
      rank: z.number().int().positive(),
    }),
  ),
  tugState: TugLiveStateSchema.optional(),
  serverNowMs: z.number().int().nonnegative(),
});

export const ServerErrorSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('error'),
  eventSeq: z.number().int().nonnegative().optional(),
  code: z.string(),
  message: z.string(),
  retryable: z.boolean().default(false),
  correlationMessageId: z.string().optional(),
});

export const ServerPongSchema = z.object({
  ...BaseEnvelopeFields,
  type: z.literal('pong'),
  serverNowMs: z.number().int().nonnegative(),
  clientSentAtMs: z.number().int().nonnegative().optional(),
});

export const ServerWsMessageSchema = z.discriminatedUnion('type', [
  ServerConnectionAckSchema,
  ServerAuthValidatedSchema,
  ServerLobbySnapshotSchema,
  ServerPlayerJoinedSchema,
  ServerPlayerDisconnectedSchema,
  ServerMatchStateSchema,
  ServerQuestionDeliveredSchema,
  ServerAnswerAcceptedSchema,
  ServerAnswerRejectedSchema,
  ServerTimerSyncSchema,
  ServerLeaderboardUpdatedSchema,
  ServerReconnectSnapshotSchema,
  ServerErrorSchema,
  ServerPongSchema,
]);

export type ServerWsMessage = z.infer<typeof ServerWsMessageSchema>;

const textEncoder = new TextEncoder();

export type WsParseResult =
  | { readonly ok: true; readonly message: ClientWsMessage }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * Validates raw inbound WebSocket frame size, JSON syntax, and Zod schema.
 */
export function parseClientWsMessage(rawData: string | ArrayBuffer): WsParseResult {
  let text: string;
  if (typeof rawData === 'string') {
    if (textEncoder.encode(rawData).byteLength > MAX_WS_MESSAGE_BYTES) {
      return {
        ok: false,
        code: 'MESSAGE_TOO_LARGE',
        message: `WebSocket payload exceeds ${MAX_WS_MESSAGE_BYTES} byte limit`,
      };
    }
    text = rawData;
  } else {
    if (rawData.byteLength > MAX_WS_MESSAGE_BYTES) {
      return {
        ok: false,
        code: 'MESSAGE_TOO_LARGE',
        message: `WebSocket payload exceeds ${MAX_WS_MESSAGE_BYTES} byte limit`,
      };
    }
    text = new TextDecoder().decode(rawData);
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return {
      ok: false,
      code: 'INVALID_JSON',
      message: 'WebSocket message must be valid JSON',
    };
  }

  const parsed = ClientWsMessageSchema.safeParse(json);
  if (!parsed.success) {
    return {
      ok: false,
      code: 'INVALID_WS_MESSAGE',
      message: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    };
  }

  return { ok: true, message: parsed.data };
}
