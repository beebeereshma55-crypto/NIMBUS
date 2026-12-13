import type {
  GameMode,
  GameType,
  QuestionType,
  ResultRevealPolicy,
  ScoringProfile,
} from '../archive/types';
import { computeRemainingMs } from './timing';
import type { CreateMatchPayload, MatchQuestionInput } from './types';

export const OFFICIAL_LIVE_QUIZ_MAX_PLAYERS = 500;
export const OFFICIAL_LIVE_QUIZ_BASE_POINTS = 500;
export const OFFICIAL_LIVE_QUIZ_TIMERS_SEC = [60, 120] as const;
export type OfficialLiveQuizTimerSec = (typeof OFFICIAL_LIVE_QUIZ_TIMERS_SEC)[number];

export interface CustomQuizRulesConfig {
  readonly scoringProfile: ScoringProfile;
  readonly negativeMarkingMilli: number;
  readonly allowAnswerChange: boolean;
  readonly allowCustomNavigation: boolean;
  readonly wholeQuizTimerSec: number | null;
  readonly maxParticipants: number;
}

export interface ResolvedMatchRules {
  readonly gameType: GameType;
  readonly mode: GameMode;
  readonly officialTimeLimitSec: OfficialLiveQuizTimerSec | null;
  readonly maxParticipants: number;
  readonly custom: CustomQuizRulesConfig;
}

export class RuleValidationError extends Error {
  public readonly code: string;
  public readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'RuleValidationError';
    this.code = code;
    this.status = status;
  }
}

export function isOfficialTimerSec(sec: number): sec is OfficialLiveQuizTimerSec {
  return sec === 60 || sec === 120;
}

/**
 * Resolves and validates authoritative match rules for Competition Mode vs Custom Mode.
 * Custom Mode options are strictly forbidden in Competition Mode so they can never affect
 * official timing, navigation, or scoring.
 */
export function resolveLiveQuizMatchRules(
  payload: Pick<
    CreateMatchPayload,
    'gameType' | 'mode' | 'questions' | 'config' | 'resultRevealPolicy'
  >,
): ResolvedMatchRules {
  const cfg = payload.config;
  const customInput = cfg?.customConfig;

  if (payload.mode === 'COMPETITION') {
    if (customInput !== undefined) {
      throw new RuleValidationError(
        'INVALID_COMPETITION_RULES',
        'Custom Mode configuration (customConfig) is forbidden in Competition Mode',
        400,
      );
    }

    if (
      cfg?.maxParticipants !== undefined &&
      cfg.maxParticipants > OFFICIAL_LIVE_QUIZ_MAX_PLAYERS
    ) {
      throw new RuleValidationError(
        'INVALID_COMPETITION_RULES',
        `Competition Mode Live Quiz supports at most ${OFFICIAL_LIVE_QUIZ_MAX_PLAYERS} players`,
        400,
      );
    }

    if (payload.gameType === 'LIVE_QUIZ') {
      const firstQ = payload.questions[0];
      const selectedTimer = cfg?.officialTimeLimitSec ?? firstQ?.timeLimitSec;
      if (selectedTimer === undefined || !isOfficialTimerSec(selectedTimer)) {
        throw new RuleValidationError(
          'INVALID_COMPETITION_RULES',
          'Official Competition Mode requires a 60-second or 120-second question timer',
          400,
        );
      }

      for (const q of payload.questions) {
        if (q.timeLimitSec !== selectedTimer) {
          throw new RuleValidationError(
            'INVALID_COMPETITION_RULES',
            `Question "${q.questionId}" timeLimitSec (${q.timeLimitSec}) must match the official ${selectedTimer}-second timer`,
            400,
          );
        }
        if (q.basePoints !== OFFICIAL_LIVE_QUIZ_BASE_POINTS) {
          throw new RuleValidationError(
            'INVALID_COMPETITION_RULES',
            `Question "${q.questionId}" basePoints (${q.basePoints}) must be ${OFFICIAL_LIVE_QUIZ_BASE_POINTS} in Competition Mode`,
            400,
          );
        }
      }

      return {
        gameType: payload.gameType,
        mode: payload.mode,
        officialTimeLimitSec: selectedTimer,
        maxParticipants: cfg?.maxParticipants ?? OFFICIAL_LIVE_QUIZ_MAX_PLAYERS,
        custom: {
          scoringProfile: 'OFFICIAL_PDF',
          negativeMarkingMilli: 0,
          allowAnswerChange: false,
          allowCustomNavigation: false,
          wholeQuizTimerSec: null,
          maxParticipants: cfg?.maxParticipants ?? OFFICIAL_LIVE_QUIZ_MAX_PLAYERS,
        },
      };
    }

    // TUG_OF_WAR in Competition Mode (placeholder until Phase 5 Tug rules)
    return {
      gameType: payload.gameType,
      mode: payload.mode,
      officialTimeLimitSec: null,
      maxParticipants: cfg?.maxParticipants ?? 10,
      custom: {
        scoringProfile: 'OFFICIAL_PDF',
        negativeMarkingMilli: 0,
        allowAnswerChange: false,
        allowCustomNavigation: false,
        wholeQuizTimerSec: null,
        maxParticipants: cfg?.maxParticipants ?? 10,
      },
    };
  }

  // CUSTOM MODE — isolated from Competition Mode
  if (cfg?.officialTimeLimitSec !== undefined && !isOfficialTimerSec(cfg.officialTimeLimitSec)) {
    throw new RuleValidationError(
      'VALIDATION_ERROR',
      'officialTimeLimitSec, if explicitly specified, must be 60 or 120',
      400,
    );
  }

  const maxParticipants =
    cfg?.maxParticipants ?? customInput?.maxParticipants ?? OFFICIAL_LIVE_QUIZ_MAX_PLAYERS;
  const negMilli = customInput?.negativeMarkingMilli ?? 0;
  const resolvedProfile: ScoringProfile =
    customInput?.scoringProfile ?? (negMilli > 0 ? 'ACCURACY_NEGATIVE' : 'ACCURACY_ONLY');

  return {
    gameType: payload.gameType,
    mode: payload.mode,
    officialTimeLimitSec: null,
    maxParticipants,
    custom: {
      scoringProfile: resolvedProfile,
      negativeMarkingMilli: resolvedProfile === 'ACCURACY_NEGATIVE' ? negMilli : 0,
      allowAnswerChange: customInput?.allowAnswerChange ?? false,
      allowCustomNavigation: customInput?.allowCustomNavigation ?? false,
      wholeQuizTimerSec: customInput?.wholeQuizTimerSec ?? null,
      maxParticipants,
    },
  };
}

/**
 * Validates host lifecycle parameters against the match's locked mode rules.
 */
export function validateHostCommandRules(params: {
  readonly gameType: GameType;
  readonly mode: GameMode;
  readonly command: string;
  readonly currentQuestionIndex: number;
  readonly questionIndex?: number;
  readonly timeLimitSecOverride?: number;
  readonly allowCustomNavigation: boolean;
}): void {
  if (params.mode === 'COMPETITION') {
    if (params.timeLimitSecOverride !== undefined) {
      throw new RuleValidationError(
        'INVALID_COMPETITION_RULES',
        'Cannot override question timer in Competition Mode',
        400,
      );
    }
    if (
      params.command === 'START_MATCH' &&
      params.questionIndex !== undefined &&
      params.questionIndex !== 0
    ) {
      throw new RuleValidationError(
        'COMPETITION_NAVIGATION_FORBIDDEN',
        'Competition Mode must start at question index 0',
        409,
      );
    }
    if (
      params.command === 'NEXT_QUESTION' &&
      params.questionIndex !== undefined &&
      params.questionIndex !== params.currentQuestionIndex + 1
    ) {
      throw new RuleValidationError(
        'COMPETITION_NAVIGATION_FORBIDDEN',
        'Competition Mode requires explicit sequential advancement to the next question',
        409,
      );
    }
    return;
  }

  // CUSTOM mode: allow jump navigation only if explicitly enabled (or sequential by default)
  if (
    !params.allowCustomNavigation &&
    params.command === 'NEXT_QUESTION' &&
    params.questionIndex !== undefined &&
    params.questionIndex !== params.currentQuestionIndex + 1
  ) {
    throw new RuleValidationError(
      'CUSTOM_NAVIGATION_DISABLED',
      'Custom navigation is not enabled for this match',
      409,
    );
  }
}

export interface ScoredAnswerOutcome {
  readonly isCorrect: boolean;
  readonly scoreDeltaMilli: number;
  readonly answerDurationMs: number;
  readonly remainingWholeSeconds: number;
}

/**
 * Official Buildathon Live Quiz scoring:
 * - Correct: 500 base points + remaining whole seconds (integer milli-points)
 * - Incorrect / unanswered: 0 points
 * - Elapsed answer time (ms) respects paused intervals via deadlineAtMs
 */
export function scoreOfficialLiveQuizAnswer(params: {
  readonly isCorrect: boolean;
  readonly serverNowMs: number;
  readonly deadlineAtMs: number;
  readonly timeLimitSec: number;
}): ScoredAnswerOutcome {
  const maxDurationMs = Math.round(params.timeLimitSec * 1000);
  const remainingMs = computeRemainingMs(params.serverNowMs, params.deadlineAtMs);
  const remainingWholeSeconds = Math.max(
    0,
    Math.min(params.timeLimitSec, Math.floor(remainingMs / 1000)),
  );
  const answerDurationMs = Math.max(0, Math.min(maxDurationMs, maxDurationMs - remainingMs));

  const scoreDeltaMilli = params.isCorrect
    ? (OFFICIAL_LIVE_QUIZ_BASE_POINTS + remainingWholeSeconds) * 1000
    : 0;

  return {
    isCorrect: params.isCorrect,
    scoreDeltaMilli,
    answerDurationMs,
    remainingWholeSeconds,
  };
}

/**
 * Isolated Custom Mode Live Quiz scoring. Never used in Competition Mode.
 */
export function scoreCustomLiveQuizAnswer(params: {
  readonly isCorrect: boolean;
  readonly serverNowMs: number;
  readonly deadlineAtMs: number;
  readonly timeLimitSec: number;
  readonly basePoints: number;
  readonly custom: CustomQuizRulesConfig;
}): ScoredAnswerOutcome {
  const maxDurationMs = Math.round(params.timeLimitSec * 1000);
  const remainingMs = computeRemainingMs(params.serverNowMs, params.deadlineAtMs);
  const remainingWholeSeconds = Math.max(
    0,
    Math.min(params.timeLimitSec, Math.floor(remainingMs / 1000)),
  );
  const answerDurationMs = Math.max(0, Math.min(maxDurationMs, maxDurationMs - remainingMs));

  const profile: ScoringProfile =
    params.custom.scoringProfile ??
    (params.custom.negativeMarkingMilli > 0 ? 'ACCURACY_NEGATIVE' : 'ACCURACY_ONLY');

  let scoreDeltaMilli = 0;
  if (params.isCorrect) {
    if (profile === 'OFFICIAL_PDF') {
      scoreDeltaMilli = (OFFICIAL_LIVE_QUIZ_BASE_POINTS + remainingWholeSeconds) * 1000;
    } else if (profile === 'ACCURACY_PLUS_SPEED') {
      scoreDeltaMilli = (params.basePoints + remainingWholeSeconds) * 1000;
    } else {
      scoreDeltaMilli = params.basePoints * 1000;
    }
  } else if (profile === 'ACCURACY_NEGATIVE') {
    scoreDeltaMilli = -Math.max(0, params.custom.negativeMarkingMilli);
  }

  return {
    isCorrect: params.isCorrect,
    scoreDeltaMilli,
    answerDurationMs,
    remainingWholeSeconds,
  };
}

/**
 * Helper used to verify whether two ranked entries tie on both score and aggregate time.
 */
export function isRankedTie(
  a: { readonly scoreMilli: number; readonly totalAnswerTimeMs: number },
  b: { readonly scoreMilli: number; readonly totalAnswerTimeMs: number },
): boolean {
  return a.scoreMilli === b.scoreMilli && a.totalAnswerTimeMs === b.totalAnswerTimeMs;
}

/**
 * Validates that result reveal policy is explicit and supported.
 */
export function isScoreVisibleForPolicy(params: {
  readonly policy: ResultRevealPolicy;
  readonly matchStatus: string;
  readonly resultsPublished: boolean;
}): boolean {
  if (params.policy === 'IMMEDIATE') {
    return true;
  }
  if (params.policy === 'AFTER_MATCH_END' && params.matchStatus === 'COMPLETED') {
    return true;
  }
  return params.resultsPublished;
}

export function isAnswerRevealVisibleForPolicy(params: {
  readonly policy: ResultRevealPolicy;
  readonly matchStatus: string;
  readonly resultsPublished: boolean;
}): boolean {
  if (params.policy === 'IMMEDIATE') {
    return true;
  }
  if (params.policy === 'SCORE_ONLY') {
    return false;
  }
  if (params.policy === 'AFTER_MATCH_END' && params.matchStatus === 'COMPLETED') {
    return true;
  }
  return (
    (params.policy === 'AFTER_ADMIN_PUBLISH' || params.policy === 'WINNERS_ONLY') &&
    params.resultsPublished
  );
}

/**
 * Normalizes whitespace and capitalization consistently for exact-match blank answers.
 */
export function normalizeExactMatchAnswer(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Evaluates an exact-match answer against accepted answer variants after consistent
 * whitespace and case normalization.
 */
export function evaluateExactMatchAnswer(params: {
  readonly submittedText: string;
  readonly acceptedAnswers: readonly string[];
}): boolean {
  const normalizedSubmitted = normalizeExactMatchAnswer(params.submittedText);
  if (!normalizedSubmitted) {
    return false;
  }
  return params.acceptedAnswers.some(
    (candidate) => normalizeExactMatchAnswer(candidate) === normalizedSubmitted,
  );
}

export type { MatchQuestionInput, QuestionType, ScoringProfile };
