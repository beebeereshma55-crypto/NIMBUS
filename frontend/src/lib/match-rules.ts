import type {
  ArchiveOutboxRecord,
  CreateMatchRequest,
  GameMode,
  GameType,
  HostCommandName,
  MatchQuestionInput,
  MatchStatus,
  ResultRevealPolicy,
} from '../contracts/api';
import { CreateMatchRequestSchema } from '../contracts/api';

export interface HostControlDefinition {
  readonly command: HostCommandName;
  readonly label: string;
  readonly variant: 'primary' | 'secondary' | 'danger' | 'amber' | 'emerald';
  readonly confirmText?: string;
}

/**
 * Converts authoritative server rope position (`[-100, +100]`) into a CSS left percentage (`[0, 100]`).
 *
 * Server contract (`worker/src/engine/tug-of-war-rules.ts`):
 * - `0` is exact center (tied scores).
 * - `+100` is maximum Team A advantage -> pulls knot LEFT toward Team A (`0%`).
 * - `-100` is maximum Team B advantage -> pulls knot RIGHT toward Team B (`100%`).
 */
export function ropePositionToLeftPercent(ropePosition: number): number {
  if (!Number.isFinite(ropePosition)) return 50;
  const clamped = Math.max(-100, Math.min(100, ropePosition));
  return 50 - clamped / 2;
}

export function formatScoreMilli(scoreMilli: number | null | undefined): string {
  if (scoreMilli === null || scoreMilli === undefined) return 'Hidden';
  const points = scoreMilli / 1000;
  if (Number.isInteger(points)) {
    return points.toLocaleString();
  }
  return points.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2 });
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const clamped = Math.max(0, ms);
  const totalSeconds = clamped / 1000;
  if (totalSeconds < 60) {
    return `${totalSeconds.toFixed(1)}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = (totalSeconds % 60).toFixed(1).padStart(4, '0');
  return `${minutes}m ${seconds}s`;
}

export function formatMatchStatus(status: MatchStatus): string {
  switch (status) {
    case 'CREATED':
      return 'Created';
    case 'LOBBY':
      return 'Waiting Room';
    case 'IN_PROGRESS':
      return 'Live';
    case 'PAUSED':
      return 'Paused';
    case 'INTERRUPTED':
      return 'Interrupted';
    case 'COMPLETED':
      return 'Completed';
    case 'CANCELLED':
      return 'Cancelled';
  }
}

export function formatRevealPolicy(policy: ResultRevealPolicy): string {
  switch (policy) {
    case 'IMMEDIATE':
      return 'Immediate reveal';
    case 'SCORE_ONLY':
      return 'Scores after publish (no answer key)';
    case 'AFTER_MATCH_END':
      return 'Auto-reveal when match ends';
    case 'AFTER_ADMIN_PUBLISH':
      return 'Hidden until admin publishes';
  }
}

export function getAvailableHostCommands(
  gameType: GameType,
  status: MatchStatus,
  resultsPublished: boolean,
): readonly HostControlDefinition[] {
  switch (status) {
    case 'CREATED':
      return [
        { command: 'OPEN_LOBBY', label: 'Open Waiting Room', variant: 'primary' },
        {
          command: 'CANCEL_MATCH',
          label: 'Cancel Match',
          variant: 'danger',
          confirmText: 'Cancel this match? This cannot be undone.',
        },
      ];
    case 'LOBBY':
      return [
        { command: 'START_MATCH', label: 'Start Match', variant: 'emerald' },
        {
          command: 'CANCEL_MATCH',
          label: 'Cancel Match',
          variant: 'danger',
          confirmText: 'Cancel this waiting room and disconnect joined players?',
        },
      ];
    case 'IN_PROGRESS':
      return gameType === 'LIVE_QUIZ'
        ? [
            { command: 'NEXT_QUESTION', label: 'Next Question', variant: 'primary' },
            { command: 'CLOSE_QUESTION', label: 'Close Round', variant: 'secondary' },
            { command: 'PAUSE_MATCH', label: 'Pause', variant: 'amber' },
            {
              command: 'END_MATCH',
              label: 'End Match',
              variant: 'danger',
              confirmText: 'End the live match now and finalize scores?',
            },
          ]
        : [
            { command: 'PAUSE_MATCH', label: 'Pause', variant: 'amber' },
            {
              command: 'END_MATCH',
              label: 'End Match',
              variant: 'danger',
              confirmText: 'End the Tug of War match now and compute the final outcome?',
            },
          ];
    case 'PAUSED':
      return [
        { command: 'RESUME_MATCH', label: 'Resume Match', variant: 'emerald' },
        {
          command: 'END_MATCH',
          label: 'End Match',
          variant: 'danger',
          confirmText: 'End the paused match now?',
        },
      ];
    case 'COMPLETED':
      return resultsPublished
        ? []
        : [{ command: 'PUBLISH_RESULTS', label: 'Publish Results', variant: 'primary' }];
    default:
      return [];
  }
}

export interface BuildMatchConfigInput {
  readonly requestId: string;
  readonly title: string;
  readonly gameType: GameType;
  readonly mode: GameMode;
  readonly resultRevealPolicy: ResultRevealPolicy;
  readonly officialTimeLimitSec: 60 | 120;
  readonly maxParticipants: number;
  readonly questions: readonly MatchQuestionInput[];
  readonly customOptions?: {
    readonly negativeMarkingPoints?: number;
    readonly allowAnswerChange?: boolean;
    readonly allowCustomNavigation?: boolean;
    readonly wholeQuizTimerSec?: number | null;
  };
}

/**
 * Builds and Zod-validates a CreateMatchRequest aligned with `worker/src/protocol/http-schemas.ts`
 * and official Buildathon Competition Mode rules.
 */
export function buildCreateMatchPayload(input: BuildMatchConfigInput): CreateMatchRequest {
  const normalizedQuestions = input.questions.map((q, index) => ({
    ...q,
    orderIndex: index,
    prompt: q.prompt.trim(),
    explanation: q.explanation.trim(),
    options: q.options.map((opt) => ({
      optionId: opt.optionId.trim(),
      label: opt.label.trim(),
    })),
    timeLimitSec:
      input.mode === 'COMPETITION' && input.gameType === 'LIVE_QUIZ'
        ? input.officialTimeLimitSec
        : q.timeLimitSec,
    basePoints:
      input.mode === 'COMPETITION' && input.gameType === 'LIVE_QUIZ'
        ? 500
        : Math.max(input.gameType === 'TUG_OF_WAR' ? 1 : 0, q.basePoints),
  }));

  if (input.mode === 'COMPETITION') {
    const cappedMax =
      input.gameType === 'TUG_OF_WAR'
        ? Math.min(10, Math.max(2, input.maxParticipants))
        : Math.min(500, Math.max(1, input.maxParticipants));

    return CreateMatchRequestSchema.parse({
      requestId: input.requestId,
      title: input.title.trim(),
      gameType: input.gameType,
      mode: 'COMPETITION',
      resultRevealPolicy: input.resultRevealPolicy,
      questions: normalizedQuestions,
      config:
        input.gameType === 'LIVE_QUIZ'
          ? {
              officialTimeLimitSec: input.officialTimeLimitSec,
              maxParticipants: cappedMax,
            }
          : {
              maxParticipants: cappedMax,
            },
    });
  }

  if (input.gameType === 'TUG_OF_WAR') {
    const cappedTugMax = Math.min(10, Math.max(2, input.maxParticipants));
    return CreateMatchRequestSchema.parse({
      requestId: input.requestId,
      title: input.title.trim(),
      gameType: 'TUG_OF_WAR',
      mode: 'CUSTOM',
      resultRevealPolicy: input.resultRevealPolicy,
      questions: normalizedQuestions,
      config: {
        maxParticipants: cappedTugMax,
      },
    });
  }

  const negMilli = Math.max(
    0,
    Math.min(1_000_000, Math.round((input.customOptions?.negativeMarkingPoints ?? 0) * 1000)),
  );
  const wholeQuizTimerSec =
    input.customOptions?.wholeQuizTimerSec && input.customOptions.wholeQuizTimerSec >= 10
      ? Math.round(input.customOptions.wholeQuizTimerSec)
      : undefined;

  return CreateMatchRequestSchema.parse({
    requestId: input.requestId,
    title: input.title.trim(),
    gameType: input.gameType,
    mode: 'CUSTOM',
    resultRevealPolicy: input.resultRevealPolicy,
    questions: normalizedQuestions,
    config: {
      maxParticipants: Math.max(1, Math.min(2000, input.maxParticipants)),
      customConfig: {
        negativeMarkingMilli: negMilli,
        allowAnswerChange: Boolean(input.customOptions?.allowAnswerChange),
        allowCustomNavigation: Boolean(input.customOptions?.allowCustomNavigation),
        ...(wholeQuizTimerSec !== undefined ? { wholeQuizTimerSec } : {}),
        maxParticipants: Math.max(1, Math.min(2000, input.maxParticipants)),
      },
    },
  });
}

/**
 * Determines whether a student may change an already-accepted answer for the active question.
 * - Competition Mode ALWAYS locks after the first accepted answer.
 * - Tug of War ALWAYS locks (Worker hardcodes `allowAnswerChange: false`).
 * - Custom Live Quiz allows changes ONLY when the server explicitly advertises `allowAnswerChange === true`
 *   and the server round deadline has not expired.
 * Never invents or assumes `true` when the backend omits this flag.
 */
export function canStudentChangeAnswer(params: {
  readonly gameType: GameType | null;
  readonly mode: GameMode;
  readonly matchStatus: MatchStatus;
  readonly serverAllowAnswerChange: boolean | undefined;
  readonly isDeadlineExpired: boolean;
}): boolean {
  if (params.mode !== 'CUSTOM') return false;
  if (params.gameType !== 'LIVE_QUIZ') return false;
  if (params.matchStatus !== 'IN_PROGRESS') return false;
  if (params.isDeadlineExpired) return false;
  return params.serverAllowAnswerChange === true;
}

export type AdminMatchResultsAvailability =
  | 'loading'
  | 'available'
  | 'archive_pending'
  | 'unavailable_backend'
  | 'not_completed';

/**
 * Classifies what the Admin Results & Archive panel can truthfully display for a selected match.
 * Never fabricates historical standings when the backend omits them.
 */
export function classifyAdminMatchResultsState(params: {
  readonly matchStatus: MatchStatus;
  readonly loadingDetails: boolean;
  readonly loadingArchive: boolean;
  readonly leaderboardCount: number;
  readonly archiveOutbox: ArchiveOutboxRecord | null | undefined;
}): AdminMatchResultsAvailability {
  if (params.loadingDetails || params.loadingArchive) {
    return 'loading';
  }
  if (params.leaderboardCount > 0) {
    return 'available';
  }
  if (params.matchStatus === 'COMPLETED') {
    if (
      params.archiveOutbox &&
      (params.archiveOutbox.status === 'PENDING' || params.archiveOutbox.status === 'RETRY_PENDING')
    ) {
      return 'archive_pending';
    }
    return 'unavailable_backend';
  }
  if (params.matchStatus === 'CANCELLED') {
    return 'unavailable_backend';
  }
  return 'not_completed';
}

export function buildJoinLink(origin: string, matchId: string, gameType?: GameType): string {
  const cleanOrigin = origin.replace(/\/$/, '');
  const entrySuffix = gameType === 'TUG_OF_WAR' ? '&entry=team' : '';
  return `${cleanOrigin}/play?matchId=${encodeURIComponent(matchId)}${entrySuffix}`;
}
