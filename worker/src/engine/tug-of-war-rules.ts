import type {
  GameMode,
  GameType,
  TieBreakOutcome,
  TugOfWarOutcome,
  TugOfWarTeamSummary,
  WinnerTeamId,
} from '../archive/types';
import { RuleValidationError } from './live-quiz-rules';
import { computeRemainingMs } from './timing';
import type { CreateMatchPayload, MatchQuestionInput } from './types';

export const TUG_MIN_TEAM_PLAYERS = 1;
export const TUG_MAX_TEAM_PLAYERS = 5;
export const TUG_MAX_TOTAL_PLAYERS = TUG_MAX_TEAM_PLAYERS * 2; // 10

/**
 * Deterministic rope boundaries and constants:
 * - Centered at 0 when Team A and Team B scores are equal.
 * - Positive values in (0, 100] represent Team A advantage.
 * - Negative values in [-100, 0) represent Team B advantage.
 */
export const TUG_ROPE_MIN = -100;
export const TUG_ROPE_CENTER = 0;
export const TUG_ROPE_MAX = 100;

export const TUG_DEFAULT_DISCONNECT_GRACE_MS = 30_000;

export type TugTeamId = 'A' | 'B';

export type TugQuestionDistributionMode = 'SHARED_SET' | 'UNIQUE_PER_PLAYER';

/**
 * Unique allocation changes the official PDF rule (every player answers every question).
 * It is therefore only valid when the match is explicitly configured in CUSTOM mode.
 */
export function validateUniqueAllocationQuestionCount(params: {
  readonly questionCount: number;
  readonly playerCount: number;
}): void {
  if (!Number.isInteger(params.playerCount) || params.playerCount < 2 || params.playerCount > TUG_MAX_TOTAL_PLAYERS) {
    throw new RuleValidationError('INVALID_PLAYER_COUNT', 'Unique allocation requires 2–10 joined players', 409);
  }
  if (!Number.isInteger(params.questionCount) || params.questionCount < params.playerCount) {
    throw new RuleValidationError('INSUFFICIENT_QUESTIONS', `Unique allocation requires at least one question per player (players=${params.playerCount}, questions=${params.questionCount})`, 409);
  }
  if (params.questionCount % params.playerCount !== 0) {
    throw new RuleValidationError('QUESTION_COUNT_NOT_DIVISIBLE', `Unique allocation requires the question count (${params.questionCount}) to be an exact multiple of the joined player count (${params.playerCount})`, 409);
  }
}

/**
 * Creates a deterministic, disjoint, equal-sized question partition for a locked roster.
 * Every question is assigned exactly once. Each player's assigned subset is independently shuffled.
 * Persist the returned assignments in SQLite before starting the match.
 */
export function generateUniqueTugQuestionAllocations(params: {
  readonly matchId: string;
  readonly participantIds: readonly string[];
  readonly orderedQuestionIds: readonly string[];
}): Record<string, string[]> {
  validateUniqueAllocationQuestionCount({
    questionCount: params.orderedQuestionIds.length,
    playerCount: params.participantIds.length,
  });
  if (new Set(params.participantIds).size !== params.participantIds.length) {
    throw new RuleValidationError('DUPLICATE_PARTICIPANT_ID', 'Participant IDs must be unique for question allocation', 409);
  }
  if (new Set(params.orderedQuestionIds).size !== params.orderedQuestionIds.length) {
    throw new RuleValidationError('DUPLICATE_QUESTION_ID', 'Question IDs must be unique for question allocation', 400);
  }
  const participants = [...params.participantIds].sort();
  const questions = [...params.orderedQuestionIds];
  const nextRand = createMulberry32(fnv1a32(`${params.matchId}#unique-allocation`));
  for (let i = questions.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    [questions[i], questions[j]] = [questions[j], questions[i]];
  }
  const perPlayer = questions.length / participants.length;
  const result: Record<string, string[]> = {};
  participants.forEach((participantId, index) => {
    const assigned = questions.slice(index * perPlayer, (index + 1) * perPlayer);
    result[participantId] = generateTugParticipantQuestionOrder({
      matchId: params.matchId,
      participantId,
      orderedQuestionIds: assigned,
    });
  });
  return result;
}

export interface ResolvedTugMatchRules {
  readonly gameType: 'TUG_OF_WAR';
  readonly mode: GameMode;
  readonly minPlayersPerTeam: number;
  readonly maxPlayersPerTeam: number;
  readonly maxTotalPlayers: number;
  readonly totalQuestionDurationSec: number;
  readonly maxTeamPossibleScoreMilliPerPlayer: number;
  readonly disconnectGraceMs: number;
}

export interface TugParticipantScoreSnapshot {
  readonly participantId: string;
  readonly teamId: TugTeamId;
  readonly scoreMilli: number;
  readonly totalAnswerTimeMs: number;
  readonly correctCount: number;
  readonly wrongCount: number;
  readonly unansweredCount: number;
  readonly finished: boolean;
}

export interface TugLiveTeamProgress {
  readonly teamId: TugTeamId;
  readonly teamName: string;
  readonly playerCount: number;
  readonly completedPlayers: number;
  readonly scoreMilli: number;
  readonly totalAnswerTimeMs: number;
  readonly correctCount: number;
  readonly wrongCount: number;
}

export interface TugLiveProgressState {
  readonly teams: {
    readonly A: TugLiveTeamProgress;
    readonly B: TugLiveTeamProgress;
  };
  readonly ropePosition: number;
  readonly ropeMin: number;
  readonly ropeMax: number;
  readonly leaderTeamId: WinnerTeamId;
}

export interface TugScoredAnswer {
  readonly isCorrect: boolean;
  readonly scoreDeltaMilli: number;
  readonly answerDurationMs: number;
}

/**
 * Validates match-level Tug of War settings at creation time.
 * Reuses per-question `timeLimitSec` and `basePoints` without adding a separate match-wide timer.
 */
export function resolveTugOfWarMatchRules(
  payload: Pick<CreateMatchPayload, 'gameType' | 'mode' | 'questions' | 'config'>,
): ResolvedTugMatchRules {
  if (payload.gameType !== 'TUG_OF_WAR') {
    throw new RuleValidationError(
      'INVALID_GAME_TYPE',
      `Expected gameType "TUG_OF_WAR", received "${payload.gameType}"`,
      400,
    );
  }
  if (payload.questions.length === 0) {
    throw new RuleValidationError(
      'VALIDATION_ERROR',
      'Tug of War requires at least 1 question',
      400,
    );
  }

  let totalQuestionDurationSec = 0;
  let maxTeamPossibleScoreMilliPerPlayer = 0;
  for (const q of payload.questions) {
    if (!Number.isInteger(q.timeLimitSec) || q.timeLimitSec <= 0) {
      throw new RuleValidationError(
        'VALIDATION_ERROR',
        `Question "${q.questionId}" must have a positive integer timeLimitSec`,
        400,
      );
    }
    if (!Number.isInteger(q.basePoints) || q.basePoints <= 0) {
      throw new RuleValidationError(
        'VALIDATION_ERROR',
        `Question "${q.questionId}" must have positive basePoints for Tug of War`,
        400,
      );
    }
    totalQuestionDurationSec += q.timeLimitSec;
    maxTeamPossibleScoreMilliPerPlayer += q.basePoints * 1000;
  }

  const maxParticipants = payload.config?.maxParticipants ?? TUG_MAX_TOTAL_PLAYERS;
  if (payload.mode === 'COMPETITION' && maxParticipants > TUG_MAX_TOTAL_PLAYERS) {
    throw new RuleValidationError(
      'INVALID_COMPETITION_RULES',
      `Official Tug of War supports at most ${TUG_MAX_TOTAL_PLAYERS} players (${TUG_MAX_TEAM_PLAYERS} per team)`,
      400,
    );
  }

  return {
    gameType: 'TUG_OF_WAR',
    mode: payload.mode,
    minPlayersPerTeam: TUG_MIN_TEAM_PLAYERS,
    maxPlayersPerTeam: TUG_MAX_TEAM_PLAYERS,
    maxTotalPlayers: Math.min(maxParticipants, TUG_MAX_TOTAL_PLAYERS),
    totalQuestionDurationSec,
    maxTeamPossibleScoreMilliPerPlayer,
    disconnectGraceMs: TUG_DEFAULT_DISCONNECT_GRACE_MS,
  };
}

/**
 * Validates team assignment and per-team 5-player capacity during student join.
 */
export function validateTugTeamJoin(params: {
  readonly teamId: unknown;
  readonly currentTeamCount: number;
}): TugTeamId {
  if (params.teamId !== 'A' && params.teamId !== 'B') {
    throw new RuleValidationError(
      'INVALID_TEAM_ID',
      'Tug of War join requires teamId "A" or "B"',
      400,
    );
  }
  if (params.currentTeamCount >= TUG_MAX_TEAM_PLAYERS) {
    throw new RuleValidationError(
      'TEAM_FULL',
      `Team ${params.teamId} already has the maximum of ${TUG_MAX_TEAM_PLAYERS} players`,
      409,
    );
  }
  return params.teamId;
}

/**
 * Validates that both Team A and Team B have 1–5 players before starting a Tug of War match.
 */
export function validateTugTeamStartReadiness(params: {
  readonly teamACount: number;
  readonly teamBCount: number;
}): void {
  if (
    params.teamACount < TUG_MIN_TEAM_PLAYERS ||
    params.teamACount > TUG_MAX_TEAM_PLAYERS ||
    params.teamBCount < TUG_MIN_TEAM_PLAYERS ||
    params.teamBCount > TUG_MAX_TEAM_PLAYERS
  ) {
    throw new RuleValidationError(
      'INVALID_TEAM_COMPOSITION',
      `Both Team A and Team B must have between ${TUG_MIN_TEAM_PLAYERS} and ${TUG_MAX_TEAM_PLAYERS} players (got A=${params.teamACount}, B=${params.teamBCount})`,
      409,
    );
  }
}

/**
 * Deterministic 32-bit FNV-1a hash + Mulberry32 PRNG for independent per-participant
 * question shuffling. GameRoom persists the output in SQLite at join time so reconnects
 * never depend on re-running or altering the shuffle.
 */
function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates an independently shuffled, deterministic array of question IDs for a participant.
 */
export function generateTugParticipantQuestionOrder(params: {
  readonly matchId: string;
  readonly participantId: string;
  readonly orderedQuestionIds: readonly string[];
}): string[] {
  const result = [...params.orderedQuestionIds];
  if (result.length <= 1) {
    return result;
  }

  const seed = fnv1a32(`${params.matchId}#${params.participantId}`);
  const nextRand = createMulberry32(seed);
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }
  return result;
}

/**
 * Server-authoritative Tug of War answer scoring and duration calculation.
 * - Correct answer earns exact `basePoints * 1000` milli-points.
 * - Incorrect or unanswered earns `0` points.
 * - Answer duration is bounded non-negative server milliseconds (`[0, timeLimitSec * 1000]`).
 */
export function scoreTugOfWarAnswer(params: {
  readonly isCorrect: boolean;
  readonly basePoints: number;
  readonly questionStartedAtMs: number;
  readonly acceptedAtMs: number;
  readonly timeLimitSec: number;
  readonly deadlineAtMs: number;
}): TugScoredAnswer {
  const maxPerQuestionMs = Math.round(params.timeLimitSec * 1000);
  const clampedNowMs = Math.min(params.acceptedAtMs, params.deadlineAtMs);
  const rawElapsedMs = clampedNowMs - params.questionStartedAtMs;
  const answerDurationMs = Math.max(0, Math.min(maxPerQuestionMs, rawElapsedMs));
  const scoreDeltaMilli = params.isCorrect ? params.basePoints * 1000 : 0;

  return {
    isCorrect: params.isCorrect,
    scoreDeltaMilli,
    answerDurationMs,
  };
}

/**
 * Deterministic bounded server-side rope-position calculation.
 *
 * Constants & Boundaries:
 * - Center (`TUG_ROPE_CENTER = 0`): returned strictly when `teamAScoreMilli === teamBScoreMilli`.
 * - Bounds: `[TUG_ROPE_MIN, TUG_ROPE_MAX]` = `[-100, +100]`.
 * - Formula:
 *   `deltaMilli = teamAScoreMilli - teamBScoreMilli`
 *   `scaleDenominator = max(1, maxTeamPossibleScoreMilli)`
 *   `scaled = Math.round((deltaMilli / scaleDenominator) * TUG_ROPE_MAX)`
 *   Sign-preserving guard: if `deltaMilli !== 0 && scaled === 0`, uses `+1` or `-1` so any
 *   non-zero score difference visibly shifts the rope toward the leading team.
 *   Result is clamped symmetrically to `[-100, +100]`.
 */
export function computeTugRopePosition(params: {
  readonly teamAScoreMilli: number;
  readonly teamBScoreMilli: number;
  readonly maxTeamPossibleScoreMilli: number;
}): number {
  const deltaMilli = params.teamAScoreMilli - params.teamBScoreMilli;
  if (deltaMilli === 0) {
    return TUG_ROPE_CENTER;
  }

  const denominator = Math.max(1, params.maxTeamPossibleScoreMilli);
  let scaled = Math.round((deltaMilli / denominator) * TUG_ROPE_MAX);
  if (scaled === 0) {
    scaled = deltaMilli > 0 ? 1 : -1;
  }
  return Math.max(TUG_ROPE_MIN, Math.min(TUG_ROPE_MAX, scaled));
}

/**
 * Computes live Team A and Team B aggregates and current rope position.
 */
export function computeTugLiveProgress(params: {
  readonly participants: readonly TugParticipantScoreSnapshot[];
  readonly maxTeamPossibleScoreMilliPerPlayer: number;
}): TugLiveProgressState {
  const summarizeTeam = (teamId: TugTeamId): TugLiveTeamProgress => {
    const members = params.participants.filter((p) => p.teamId === teamId);
    return {
      teamId,
      teamName: `Team ${teamId}`,
      playerCount: members.length,
      completedPlayers: members.filter((m) => m.finished).length,
      scoreMilli: members.reduce((sum, m) => sum + m.scoreMilli, 0),
      totalAnswerTimeMs: members.reduce((sum, m) => sum + m.totalAnswerTimeMs, 0),
      correctCount: members.reduce((sum, m) => sum + m.correctCount, 0),
      wrongCount: members.reduce((sum, m) => sum + m.wrongCount, 0),
    };
  };

  const teamA = summarizeTeam('A');
  const teamB = summarizeTeam('B');
  const maxTeamCapacity = Math.max(teamA.playerCount, teamB.playerCount, 1);
  const maxTeamPossibleScoreMilli =
    Math.max(1, params.maxTeamPossibleScoreMilliPerPlayer) * maxTeamCapacity;

  const ropePosition = computeTugRopePosition({
    teamAScoreMilli: teamA.scoreMilli,
    teamBScoreMilli: teamB.scoreMilli,
    maxTeamPossibleScoreMilli,
  });

  const leaderTeamId: WinnerTeamId =
    teamA.scoreMilli > teamB.scoreMilli
      ? 'A'
      : teamB.scoreMilli > teamA.scoreMilli
        ? 'B'
        : 'TIE';

  return {
    teams: { A: teamA, B: teamB },
    ropePosition,
    ropeMin: TUG_ROPE_MIN,
    ropeMax: TUG_ROPE_MAX,
    leaderTeamId,
  };
}

/**
 * Computes final immutable TugOfWarOutcome compatible with Phase 2 DynamoDB archiving.
 * - Highest total score wins (`HIGHER_SCORE`).
 * - Tied total score uses lower aggregate answer time (`LOWER_AGGREGATE_TIME`).
 * - Equal score and equal aggregate answer time yields `EXACT_TIE` with `winnerTeamId = 'TIE'`.
 * - Equal team scores always produce `ropeFinalPosition = 0`, even when time breaks the tie.
 */
export function computeTugOfWarOutcome(params: {
  readonly participants: readonly TugParticipantScoreSnapshot[];
  readonly maxTeamPossibleScoreMilliPerPlayer: number;
}): TugOfWarOutcome {
  const progress = computeTugLiveProgress(params);
  const toSummary = (t: TugLiveTeamProgress): TugOfWarTeamSummary => ({
    teamId: t.teamId,
    teamName: t.teamName,
    playerCount: Math.max(1, t.playerCount),
    scoreMilli: t.scoreMilli,
    totalAnswerTimeMs: t.totalAnswerTimeMs,
  });

  const teamA = toSummary(progress.teams.A);
  const teamB = toSummary(progress.teams.B);

  let winnerTeamId: WinnerTeamId;
  let tieBreakOutcome: TieBreakOutcome;

  if (teamA.scoreMilli > teamB.scoreMilli) {
    winnerTeamId = 'A';
    tieBreakOutcome = 'HIGHER_SCORE';
  } else if (teamB.scoreMilli > teamA.scoreMilli) {
    winnerTeamId = 'B';
    tieBreakOutcome = 'HIGHER_SCORE';
  } else if (teamA.totalAnswerTimeMs < teamB.totalAnswerTimeMs) {
    winnerTeamId = 'A';
    tieBreakOutcome = 'LOWER_AGGREGATE_TIME';
  } else if (teamB.totalAnswerTimeMs < teamA.totalAnswerTimeMs) {
    winnerTeamId = 'B';
    tieBreakOutcome = 'LOWER_AGGREGATE_TIME';
  } else {
    winnerTeamId = 'TIE';
    tieBreakOutcome = 'EXACT_TIE';
  }

  return {
    teams: { A: teamA, B: teamB },
    winnerTeamId,
    tieBreakOutcome,
    ropeFinalPosition: progress.ropePosition,
  };
}

/**
 * Helper to validate whether a submitted questionId matches the participant's current step.
 */
export function assertParticipantExpectedQuestion(params: {
  readonly questionOrder: readonly string[];
  readonly currentStepIndex: number;
  readonly submittedQuestionId: string;
}): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (
    params.currentStepIndex < 0 ||
    params.currentStepIndex >= params.questionOrder.length
  ) {
    return {
      ok: false,
      reason: 'Participant has already completed all questions',
    };
  }
  const expectedQuestionId = params.questionOrder[params.currentStepIndex];
  if (params.submittedQuestionId !== expectedQuestionId) {
    return {
      ok: false,
      reason: `Expected participant question "${expectedQuestionId}", received "${params.submittedQuestionId}"`,
    };
  }
  return { ok: true };
}

export function isTugQuestionDeadlinePassed(params: {
  readonly nowMs: number;
  readonly deadlineAtMs: number | null;
  readonly graceMs?: number;
}): boolean {
  if (params.deadlineAtMs === null) {
    return true;
  }
  return computeRemainingMs(params.nowMs - Math.max(0, params.graceMs ?? 0), params.deadlineAtMs) === 0 &&
    params.nowMs > params.deadlineAtMs + Math.max(0, params.graceMs ?? 0);
}

export type { GameType, MatchQuestionInput };
