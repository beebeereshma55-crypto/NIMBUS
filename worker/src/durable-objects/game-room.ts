import { DurableObject } from 'cloudflare:workers';
import { z } from 'zod';
import { ArchiveService } from '../archive/archive-service';
import { sha256Canonical } from '../archive/chunking';
import { classifyAwsError, redactSecretPatterns } from '../archive/errors';
import type { AnswerRecord, ArchiveMatchInput, QuestionSnapshotItem } from '../archive/types';
import { verifyAdminToken } from '../auth/admin-auth';
import { constantTimeEqual, generateSafeId, generateSecureToken, sha256Hex } from '../auth/tokens';
import { createWorkerDynamoContext } from '../aws/dynamodb-client';
import {
  evaluateExactMatchAnswer,
  isAnswerRevealVisibleForPolicy,
  isScoreVisibleForPolicy,
  OFFICIAL_LIVE_QUIZ_BASE_POINTS,
  OFFICIAL_LIVE_QUIZ_MAX_PLAYERS,
  resolveLiveQuizMatchRules,
  RuleValidationError,
  scoreCustomLiveQuizAnswer,
  scoreOfficialLiveQuizAnswer,
  validateHostCommandRules,
  type CustomQuizRulesConfig,
  type OfficialLiveQuizTimerSec,
  type QuestionType,
} from '../engine/live-quiz-rules';
import {
  assertParticipantExpectedQuestion,
  computeTugLiveProgress,
  computeTugOfWarOutcome,
  generateMirroredUniqueTugQuestionAllocations,
  generateTugParticipantQuestionOrder,
  resolveTugOfWarMatchRules,
  scoreTugOfWarAnswer,
  shuffleQuestionOrderCrypto,
  TUG_ROPE_CENTER,
  validateTugTeamJoin,
  validateTugTeamStartReadiness,
  type TugUniqueSlotSummary,
} from '../engine/tug-of-war-rules';
import {
  GAME_ROOM_MIGRATIONS,
  runSqliteMigrations,
  type SqlStorageLike,
} from '../engine/sqlite-migrations';
import {
  assertEventSeqNotStale,
  computeDeadlineMs,
  computeRemainingMs,
  DEFAULT_DEADLINE_GRACE_MS,
  DEFAULT_RECONNECT_TOKEN_TTL_MS,
  DEFAULT_STALE_INTERRUPTION_THRESHOLD_MS,
  isDeadlinePassed,
  WindowRateLimiter,
} from '../engine/timing';
import type {
  AdminParticipantView,
  CreateMatchPayload,
  EngineSnapshotView,
  MatchStatus,
  PublicParticipantView,
  PublicQuestionView,
  RejectedJoinAttemptView,
  RoundStatus,
  SessionRole,
  TugLiveStateView,
  WebSocketSessionAttachment,
} from '../engine/types';
import type { WorkerEnv } from '../env';
import {
  HostLifecycleCommandSchema,
  JoinMatchRequestSchema,
  ParticipantMyResultsRequestSchema,
  ReconnectHttpRequestSchema,
  RevokeSessionRequestSchema,
  RosterJoinMatchRequestSchema,
} from '../protocol/http-schemas';
import {
  MAX_WS_MESSAGE_BYTES,
  parseClientWsMessage,
  WS_PROTOCOL_VERSION,
  type ClientWsMessage,
  type ServerWsMessage,
} from '../protocol/ws-protocol';
import { getStudentById } from '../student-registry';
import type { GameCoordinator } from './game-coordinator';

export type HostLifecycleCommandInput = z.infer<typeof HostLifecycleCommandSchema>;

export const DEFAULT_SESSION_TOKEN_TTL_MS = 4 * 3_600_000; // 4 hours
export const DEFAULT_UNAUTH_HANDSHAKE_TIMEOUT_MS = 10_000; // 10 seconds
export const DEFAULT_LEADERBOARD_COALESCE_MS = 300;
export const DEFAULT_MAX_ARCHIVE_ATTEMPTS = 10;
export const DEFAULT_HTTP_RATE_LIMIT_MAX = 20;
export const DEFAULT_HTTP_RATE_LIMIT_WINDOW_MS = 10_000;
export const MAX_PLAYER_LEADERBOARD_ENTRIES = 25;

export class GameRoomError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(`[${code}:${statusCode}] ${message}`);
    this.name = 'GameRoomError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

interface MatchStateRow extends Record<string, unknown> {
  id: number;
  match_id: string;
  title: string;
  game_type: 'LIVE_QUIZ' | 'TUG_OF_WAR';
  mode: 'COMPETITION' | 'CUSTOM';
  status: MatchStatus;
  result_reveal_policy: 'IMMEDIATE' | 'SCORE_ONLY' | 'AFTER_MATCH_END' | 'AFTER_ADMIN_PUBLISH' | 'WINNERS_ONLY';
  results_published: number;
  results_published_at_ms: number | null;
  published_version: number;
  created_by_admin_id: string;
  created_at_ms: number;
  started_at_ms: number | null;
  completed_at_ms: number | null;
  paused_at_ms: number | null;
  interrupted_reason: string | null;
  event_seq: number;
  current_question_index: number;
  config_json: string;
  coordinator_sync_pending: number;
  leaderboard_dirty: number;
  match_deadline_at_ms: number | null;
  match_remaining_ms_on_pause: number | null;
}

interface QuestionRow extends Record<string, unknown> {
  question_index: number;
  question_id: string;
  question_type?: QuestionType;
  topic?: string | null;
  prompt: string;
  options_json: string;
  correct_option_id: string;
  accepted_answers_json?: string | null;
  explanation: string;
  time_limit_sec: number;
  base_points: number;
}

interface ParticipantRow extends Record<string, unknown> {
  participant_id: string;
  display_name: string;
  student_id: string;
  team_id: 'A' | 'B' | null;
  score_milli: number;
  total_answer_time_ms: number;
  correct_count: number;
  wrong_count: number;
  unanswered_count: number;
  visibility_change_count: number;
  ready: number;
  joined_at_ms: number;
  finished_at_ms: number | null;
  question_order_json: string | null;
  current_step_index: number;
  current_question_started_at_ms: number | null;
  disconnected_at_ms: number | null;
  roll_number?: string | null;
  branch?: string | null;
  section?: string | null;
  removed_at_ms?: number | null;
  removed_by_admin_id?: string | null;
}

interface JoinAttemptRow extends Record<string, unknown> {
  attempt_id: number;
  student_id: string;
  display_name: string;
  team_id: string | null;
  reason_code: string;
  message: string;
  attempted_at_ms: number;
}

interface SessionRow extends Record<string, unknown> {
  session_id: string;
  role: SessionRole;
  principal_id: string;
  session_token_hash: string;
  session_token_expires_at_ms: number | null;
  reconnect_token_hash: string | null;
  reconnect_token_expires_at_ms: number | null;
  connected: number;
  last_seen_at_ms: number;
  created_at_ms: number;
  revoked_at_ms: number | null;
}

interface ActiveRoundRow extends Record<string, unknown> {
  id: number;
  question_index: number;
  question_id: string;
  round_status: RoundStatus;
  started_at_ms: number | null;
  deadline_at_ms: number | null;
  remaining_ms_on_pause: number | null;
  closed_at_ms: number | null;
  round_version: number;
}

interface AcceptedAnswerRow extends Record<string, unknown> {
  answer_id: string;
  participant_id: string;
  question_id: string;
  question_index: number;
  selected_option_id: string;
  is_correct: number;
  score_delta_milli: number;
  answer_duration_ms: number;
  accepted_at_ms: number;
  idempotency_key: string;
}

interface OutboxRow extends Record<string, unknown> {
  id: number;
  match_id: string;
  status: 'PENDING' | 'RETRY_PENDING' | 'COMPLETED' | 'PERMANENT_FAILURE';
  attempts: number;
  archive_payload_json: string;
  archive_digest: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  next_retry_at_ms: number | null;
  created_at_ms: number;
  updated_at_ms: number;
  completed_at_ms: number | null;
  publish_sync_status: 'NONE' | 'PENDING' | 'SYNCED' | 'PERMANENT_FAILURE';
  publish_sync_attempts: number;
  publish_next_retry_at_ms: number | null;
}

interface MatchConfigJson {
  readonly defaultRoundGraceMs: number;
  readonly reconnectTokenTtlMs: number;
  readonly sessionTokenTtlMs: number;
  readonly staleInterruptionThresholdMs: number;
  readonly unauthHandshakeTimeoutMs: number;
  readonly leaderboardCoalesceMs: number;
  readonly maxArchiveAttempts: number;
  readonly httpRateLimitMaxRequests: number;
  readonly httpRateLimitWindowMs: number;
  readonly officialTimeLimitSec: OfficialLiveQuizTimerSec | null;
  readonly maxParticipants: number;
  readonly questionDistributionMode: 'SHARED_SET' | 'UNIQUE_PER_PLAYER';
  readonly jumbleQuestions?: boolean;
  readonly uniqueAllocationSummary?: TugUniqueSlotSummary;
  readonly requireRosterVerification?: boolean;
  readonly usePermanentStudentRegistry?: boolean;
  readonly customConfig: CustomQuizRulesConfig;
}

interface LeaderboardEntryView extends PublicParticipantView {
  readonly rank: number;
}

function toPublicQuestion(q: QuestionRow): PublicQuestionView {
  return {
    questionIndex: q.question_index,
    questionId: q.question_id,
    questionType: q.question_type ?? 'MULTIPLE_CHOICE',
    ...(q.topic ? { topic: q.topic } : {}),
    prompt: q.prompt,
    options: JSON.parse(q.options_json) as Array<{ optionId: string; label: string }>,
    timeLimitSec: q.time_limit_sec,
    basePoints: q.base_points,
  };
}

function toPublicParticipant(
  p: ParticipantRow,
  connected: boolean,
  revealScores: boolean,
): PublicParticipantView {
  return {
    participantId: p.participant_id,
    displayName: p.display_name,
    teamId: p.team_id,
    scoreMilli: revealScores ? p.score_milli : null,
    totalAnswerTimeMs: revealScores ? p.total_answer_time_ms : null,
    correctCount: revealScores ? p.correct_count : null,
    wrongCount: revealScores ? p.wrong_count : null,
    unansweredCount: revealScores ? p.unanswered_count : null,
    connected,
  };
}

/**
 * Authoritative per-match real-time Durable Object engine backed by SQLite,
 * native WebSocket Hibernation, and Durable Object Alarms.
 */
export class GameRoom extends DurableObject<WorkerEnv> {
  private readonly sql: SqlStorageLike;
  private readonly wsRateLimiter = new WindowRateLimiter(40, 5_000);
  private httpRateLimiter: WindowRateLimiter | null = null;
  private httpRateLimiterKeyConfig = '';
  private lastLeaderboardBroadcastAtMs = 0;
  private leaderboardCoalesceScheduled = false;
  public leaderboardBroadcastCount = 0;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.sql = ctx.storage.sql as unknown as SqlStorageLike;

    ctx.blockConcurrencyWhile(async () => {
      runSqliteMigrations({
        sql: this.sql,
        transactionSync: (fn) => this.ctx.storage.transactionSync(fn),
        migrations: GAME_ROOM_MIGRATIONS,
      });
    });
  }

  private getMatchStateOrThrow(): MatchStateRow {
    const rows = this.sql
      .exec<MatchStateRow>('SELECT * FROM match_state WHERE id = 1')
      .toArray();
    if (rows.length === 0) {
      throw new GameRoomError('NOT_FOUND', 'Match room is not initialized', 404);
    }
    return rows[0];
  }

  private getMatchConfig(state: MatchStateRow): MatchConfigJson {
    const parsed = JSON.parse(state.config_json) as Partial<MatchConfigJson>;
    return {
      defaultRoundGraceMs: parsed.defaultRoundGraceMs ?? DEFAULT_DEADLINE_GRACE_MS,
      reconnectTokenTtlMs: parsed.reconnectTokenTtlMs ?? DEFAULT_RECONNECT_TOKEN_TTL_MS,
      sessionTokenTtlMs: parsed.sessionTokenTtlMs ?? DEFAULT_SESSION_TOKEN_TTL_MS,
      staleInterruptionThresholdMs:
        parsed.staleInterruptionThresholdMs ?? DEFAULT_STALE_INTERRUPTION_THRESHOLD_MS,
      unauthHandshakeTimeoutMs:
        parsed.unauthHandshakeTimeoutMs ?? DEFAULT_UNAUTH_HANDSHAKE_TIMEOUT_MS,
      leaderboardCoalesceMs: parsed.leaderboardCoalesceMs ?? DEFAULT_LEADERBOARD_COALESCE_MS,
      maxArchiveAttempts: parsed.maxArchiveAttempts ?? DEFAULT_MAX_ARCHIVE_ATTEMPTS,
      httpRateLimitMaxRequests: parsed.httpRateLimitMaxRequests ?? DEFAULT_HTTP_RATE_LIMIT_MAX,
      httpRateLimitWindowMs: parsed.httpRateLimitWindowMs ?? DEFAULT_HTTP_RATE_LIMIT_WINDOW_MS,
      officialTimeLimitSec: parsed.officialTimeLimitSec ?? null,
      maxParticipants: parsed.maxParticipants ?? OFFICIAL_LIVE_QUIZ_MAX_PLAYERS,
      questionDistributionMode: parsed.questionDistributionMode ?? 'SHARED_SET',
      jumbleQuestions: parsed.jumbleQuestions ?? false,
      ...(parsed.uniqueAllocationSummary
        ? { uniqueAllocationSummary: parsed.uniqueAllocationSummary }
        : {}),
      requireRosterVerification: parsed.requireRosterVerification ?? false,
      usePermanentStudentRegistry: parsed.usePermanentStudentRegistry ?? false,
      customConfig: parsed.customConfig
        ? {
            scoringProfile:
              parsed.customConfig.scoringProfile ??
              (parsed.customConfig.negativeMarkingMilli > 0
                ? 'ACCURACY_NEGATIVE'
                : 'ACCURACY_ONLY'),
            negativeMarkingMilli: parsed.customConfig.negativeMarkingMilli ?? 0,
            allowAnswerChange: parsed.customConfig.allowAnswerChange ?? false,
            allowCustomNavigation: parsed.customConfig.allowCustomNavigation ?? false,
            wholeQuizTimerSec: parsed.customConfig.wholeQuizTimerSec ?? null,
            maxParticipants:
              parsed.customConfig.maxParticipants ??
              parsed.maxParticipants ??
              OFFICIAL_LIVE_QUIZ_MAX_PLAYERS,
          }
        : {
            scoringProfile: 'OFFICIAL_PDF',
            negativeMarkingMilli: 0,
            allowAnswerChange: false,
            allowCustomNavigation: false,
            wholeQuizTimerSec: null,
            maxParticipants: parsed.maxParticipants ?? OFFICIAL_LIVE_QUIZ_MAX_PLAYERS,
          },
    };
  }

  private canRevealScoresToPlayer(state: MatchStateRow): boolean {
    return isScoreVisibleForPolicy({
      policy: state.result_reveal_policy,
      matchStatus: state.status,
      resultsPublished: state.results_published === 1,
    });
  }

  private canRevealAnswersToPlayer(state: MatchStateRow): boolean {
    return isAnswerRevealVisibleForPolicy({
      policy: state.result_reveal_policy,
      matchStatus: state.status,
      resultsPublished: state.results_published === 1,
    });
  }

  private getActiveRound(): ActiveRoundRow | null {
    const rows = this.sql
      .exec<ActiveRoundRow>('SELECT * FROM active_round WHERE id = 1')
      .toArray();
    return rows.length > 0 ? rows[0] : null;
  }

  private getQuestionCount(): number {
    return this.sql
      .exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM match_questions')
      .one().cnt;
  }

  private computeMatchRemainingMs(state: MatchStateRow, nowMs: number): number | null {
    if (state.match_deadline_at_ms !== null) {
      return computeRemainingMs(nowMs, state.match_deadline_at_ms);
    }
    return state.match_remaining_ms_on_pause;
  }

  private getQuestionByIndex(index: number): QuestionRow | null {
    const rows = this.sql
      .exec<QuestionRow>('SELECT * FROM match_questions WHERE question_index = ?', index)
      .toArray();
    return rows.length > 0 ? rows[0] : null;
  }

  private appendEventInTx(eventType: string, payload: unknown, nowMs: number): number {
    const row = this.sql
      .exec<{ event_seq: number }>('SELECT event_seq FROM match_state WHERE id = 1')
      .one();
    const nextSeq = row.event_seq + 1;
    this.sql.exec('UPDATE match_state SET event_seq = ? WHERE id = 1', nextSeq);
    this.sql.exec(
      'INSERT INTO match_events (seq, event_type, payload_json, created_at_ms) VALUES (?, ?, ?, ?)',
      nextSeq,
      eventType,
      JSON.stringify(payload),
      nowMs,
    );
    return nextSeq;
  }

  private saveRecoverySnapshotInTx(seq: number, status: MatchStatus, nowMs: number): void {
    const state = this.getMatchStateOrThrow();
    const round = this.getActiveRound();
    const participantCount = this.sql
      .exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM participants WHERE removed_at_ms IS NULL')
      .one().cnt;
    this.sql.exec(
      'INSERT INTO recovery_snapshots (seq, match_status, state_json, created_at_ms) VALUES (?, ?, ?, ?)',
      seq,
      status,
      JSON.stringify({
        matchId: state.match_id,
        status,
        currentQuestionIndex: state.current_question_index,
        round,
        participantCount,
      }),
      nowMs,
    );
  }

  /**
   * Reconciles SQLite `sessions.connected` against live hibernated/active sockets
   * and returns the live connected player principal IDs.
   */
  private reconcileAndGetConnectedPlayers(): Set<string> {
    const connectedPrincipals = new Set<string>();
    const liveSessionIds = new Set<string>();

    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WebSocketSessionAttachment | null;
      if (att?.authenticated) {
        liveSessionIds.add(att.sessionId);
        if (att.role === 'PLAYER') {
          connectedPrincipals.add(att.principalId);
        }
      }
    }

    const dbConnected = this.sql
      .exec<{ session_id: string }>('SELECT session_id FROM sessions WHERE connected = 1')
      .toArray();
    for (const row of dbConnected) {
      if (!liveSessionIds.has(row.session_id)) {
        this.sql.exec('UPDATE sessions SET connected = 0 WHERE session_id = ?', row.session_id);
      }
    }

    return connectedPrincipals;
  }

  private buildPublicParticipants(revealScores: boolean): PublicParticipantView[] {
    const connectedSet = this.reconcileAndGetConnectedPlayers();
    const rows = this.sql
      .exec<ParticipantRow>('SELECT * FROM participants WHERE removed_at_ms IS NULL ORDER BY joined_at_ms ASC')
      .toArray();
    return rows.map((p) =>
      toPublicParticipant(p, connectedSet.has(p.participant_id), revealScores),
    );
  }

  private buildLeaderboard(revealScores: boolean): LeaderboardEntryView[] {
    const connectedSet = this.reconcileAndGetConnectedPlayers();
    const rows = this.sql
      .exec<ParticipantRow>(
        'SELECT * FROM participants WHERE removed_at_ms IS NULL ORDER BY score_milli DESC, total_answer_time_ms ASC, participant_id ASC',
      )
      .toArray();

    let lastScore: number | null = null;
    let lastTime: number | null = null;
    let lastRank = 0;

    return rows.map((p, index) => {
      let rank: number;
      if (p.score_milli === lastScore && p.total_answer_time_ms === lastTime) {
        rank = lastRank;
      } else {
        rank = index + 1;
        lastScore = p.score_milli;
        lastTime = p.total_answer_time_ms;
        lastRank = rank;
      }
      return {
        ...toPublicParticipant(p, connectedSet.has(p.participant_id), revealScores),
        rank,
      };
    });
  }

  private broadcastLobbySnapshots(
    state: MatchStateRow,
    eventSeq: number,
    includePlayers = false,
  ): void {
    const hostParticipants = this.buildPublicParticipants(true);
    this.broadcastMessage(
      {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: state.match_id,
        type: 'lobby.snapshot',
        eventSeq,
        status: state.status,
        participants: hostParticipants,
      },
      'HOST',
    );

    if (!includePlayers) {
      return;
    }

    const playerParticipants = this.canRevealScoresToPlayer(state)
      ? hostParticipants
      : this.buildPublicParticipants(false);
    this.broadcastMessage(
      {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: state.match_id,
        type: 'lobby.snapshot',
        eventSeq,
        status: state.status,
        participants: playerParticipants.slice(0, MAX_PLAYER_LEADERBOARD_ENTRIES),
      },
      'PLAYER',
    );
  }

  private scheduleLeaderboardCoalesce(nowMs: number, coalesceMs: number): void {
    if (coalesceMs <= 0 || nowMs - this.lastLeaderboardBroadcastAtMs >= coalesceMs) {
      this.flushCoalescedLeaderboard(nowMs, { includePlayers: false });
      return;
    }
    if (this.leaderboardCoalesceScheduled) {
      return;
    }
    this.leaderboardCoalesceScheduled = true;
    const waitMs = Math.max(10, coalesceMs - (nowMs - this.lastLeaderboardBroadcastAtMs));
    this.ctx.waitUntil(
      new Promise<void>((resolve) => {
        setTimeout(() => {
          this.leaderboardCoalesceScheduled = false;
          try {
            this.flushCoalescedLeaderboard(Date.now(), { includePlayers: false });
          } finally {
            resolve();
          }
        }, waitMs);
      }),
    );
  }

  /**
   * Emits at most one coalesced leaderboard update per window:
   * full entries to HOST sockets, and policy-gated capped entries to PLAYER sockets
   * (by default only on post-question/post-match flushes, never per answer).
   */
  public flushCoalescedLeaderboard(
    nowMs = Date.now(),
    options?: { readonly force?: boolean; readonly includePlayers?: boolean },
  ): void {
    const rows = this.sql
      .exec<MatchStateRow>('SELECT * FROM match_state WHERE id = 1')
      .toArray();
    if (rows.length === 0 || (!options?.force && rows[0].leaderboard_dirty === 0)) {
      return;
    }
    const state = rows[0];
    this.sql.exec('UPDATE match_state SET leaderboard_dirty = 0 WHERE id = 1');
    this.lastLeaderboardBroadcastAtMs = nowMs;
    this.leaderboardBroadcastCount += 1;

    const fullEntries = this.buildLeaderboard(true);
    const tugState = this.buildTugLiveState(state);
    this.broadcastMessage(
      {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: state.match_id,
        type: 'leaderboard.updated',
        eventSeq: state.event_seq,
        entries: fullEntries,
        ...(tugState ? { tugState } : {}),
      },
      'HOST',
    );

    if ((options?.includePlayers ?? true) && this.canRevealScoresToPlayer(state)) {
      const playerEntries =
        state.result_reveal_policy === 'WINNERS_ONLY'
          ? fullEntries.filter((entry) => entry.rank <= 3)
          : fullEntries.slice(0, MAX_PLAYER_LEADERBOARD_ENTRIES);
      this.broadcastMessage(
        {
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: generateSafeId('msg', 6),
          matchId: state.match_id,
          type: 'leaderboard.updated',
          eventSeq: state.event_seq,
          entries: playerEntries,
          ...(tugState ? { tugState } : {}),
        },
        'PLAYER',
      );
    }
  }

  private getQuestionById(questionId: string): QuestionRow | null {
    const rows = this.sql
      .exec<QuestionRow>('SELECT * FROM match_questions WHERE question_id = ?', questionId)
      .toArray();
    return rows.length > 0 ? rows[0] : null;
  }

  private buildTugLiveState(state: MatchStateRow): TugLiveStateView | undefined {
    if (state.game_type !== 'TUG_OF_WAR') {
      return undefined;
    }
    const config = this.getMatchConfig(state);
    const questions = this.sql
      .exec<QuestionRow>('SELECT base_points, time_limit_sec FROM match_questions')
      .toArray();
    const maxTeamPossibleScoreMilliPerPlayer = questions.reduce((sum, q) => {
      if (state.mode === 'CUSTOM') {
        if (config.customConfig.scoringProfile === 'OFFICIAL_PDF') {
          return sum + (OFFICIAL_LIVE_QUIZ_BASE_POINTS + q.time_limit_sec) * 1000;
        }
        if (config.customConfig.scoringProfile === 'ACCURACY_PLUS_SPEED') {
          return sum + (q.base_points + q.time_limit_sec) * 1000;
        }
      }
      return sum + q.base_points * 1000;
    }, 0);
    const participants = this.sql
      .exec<ParticipantRow>('SELECT * FROM participants WHERE removed_at_ms IS NULL ORDER BY participant_id ASC')
      .toArray();
    const progress = computeTugLiveProgress({
      participants: participants.map((p) => ({
        participantId: p.participant_id,
        teamId: p.team_id === 'B' ? 'B' : 'A',
        scoreMilli: p.score_milli,
        totalAnswerTimeMs: p.total_answer_time_ms,
        correctCount: p.correct_count,
        wrongCount: p.wrong_count,
        unansweredCount: p.unanswered_count,
        finished: p.finished_at_ms !== null,
      })),
      maxTeamPossibleScoreMilliPerPlayer,
    });
    const sumTeamField = (
      teamId: 'A' | 'B',
      selector: (p: ParticipantRow) => number,
    ): number =>
      participants.filter((p) => p.team_id === teamId).reduce((acc, p) => acc + selector(p), 0);

    return {
      teams: {
        A: {
          teamId: 'A',
          playerCount: progress.teams.A.playerCount,
          finishedCount: progress.teams.A.completedPlayers,
          totalScoreMilli: progress.teams.A.scoreMilli,
          aggregateAnswerTimeMs: progress.teams.A.totalAnswerTimeMs,
          totalCorrect: progress.teams.A.correctCount,
          totalWrong: progress.teams.A.wrongCount,
          totalUnanswered: sumTeamField('A', (p) => p.unanswered_count),
          stepsCompleted: sumTeamField('A', (p) => p.current_step_index),
        },
        B: {
          teamId: 'B',
          playerCount: progress.teams.B.playerCount,
          finishedCount: progress.teams.B.completedPlayers,
          totalScoreMilli: progress.teams.B.scoreMilli,
          aggregateAnswerTimeMs: progress.teams.B.totalAnswerTimeMs,
          totalCorrect: progress.teams.B.correctCount,
          totalWrong: progress.teams.B.wrongCount,
          totalUnanswered: sumTeamField('B', (p) => p.unanswered_count),
          stepsCompleted: sumTeamField('B', (p) => p.current_step_index),
        },
      },
      leadingTeamId: progress.leaderTeamId,
      ropePosition: progress.ropePosition,
      ropeRange: {
        min: progress.ropeMin,
        center: TUG_ROPE_CENTER,
        max: progress.ropeMax,
      },
    };
  }

  private buildArchivePayloadInTx(state: MatchStateRow, completedAtIso: string): ArchiveMatchInput {
    const questions = this.sql
      .exec<QuestionRow>('SELECT * FROM match_questions ORDER BY question_index ASC')
      .toArray();
    const participants = this.sql
      .exec<ParticipantRow>('SELECT * FROM participants WHERE removed_at_ms IS NULL ORDER BY participant_id ASC')
      .toArray();
    const answers = this.sql
      .exec<AcceptedAnswerRow>('SELECT * FROM accepted_answers ORDER BY question_index ASC')
      .toArray();

    const snapshotQuestions: QuestionSnapshotItem[] = questions.map((q) => {
      const qType = q.question_type ?? 'MULTIPLE_CHOICE';
      const acceptedAnswers = q.accepted_answers_json
        ? (JSON.parse(q.accepted_answers_json) as string[])
        : undefined;
      return {
        questionId: q.question_id,
        orderIndex: q.question_index,
        ...(qType !== 'MULTIPLE_CHOICE' ? { questionType: qType } : {}),
        ...(q.topic ? { topic: q.topic } : {}),
        prompt: q.prompt,
        options: JSON.parse(q.options_json) as Array<{ optionId: string; label: string }>,
        correctOptionId: q.correct_option_id,
        ...(acceptedAnswers ? { acceptedAnswers } : {}),
        explanation: q.explanation,
        timeLimitSec: q.time_limit_sec,
        basePoints: q.base_points,
      };
    });

    const answersByParticipantId: Record<string, AnswerRecord[]> = {};
    for (const p of participants) {
      answersByParticipantId[p.participant_id] = [];
    }
    for (const a of answers) {
      const list = answersByParticipantId[a.participant_id];
      if (list) {
        list.push({
          questionId: a.question_id,
          questionOrder: a.question_index,
          selectedOptionId: a.selected_option_id,
          isCorrect: a.is_correct === 1,
          scoreDeltaMilli: a.score_delta_milli,
          answerDurationMs: a.answer_duration_ms,
          submittedAt: new Date(a.accepted_at_ms).toISOString(),
          idempotencyKey: a.idempotency_key,
        });
      }
    }

    let tugOfWarOutcome: ArchiveMatchInput['summary']['tugOfWarOutcome'];
    let winnerTeamId: ArchiveMatchInput['summary']['winnerTeamId'];
    if (state.game_type === 'TUG_OF_WAR') {
      const maxTeamPossibleScoreMilliPerPlayer = questions.reduce(
        (sum, q) => sum + q.base_points * 1000,
        0,
      );
      tugOfWarOutcome = computeTugOfWarOutcome({
        participants: participants.map((p) => ({
          participantId: p.participant_id,
          teamId: p.team_id === 'B' ? 'B' : 'A',
          scoreMilli: p.score_milli,
          totalAnswerTimeMs: p.total_answer_time_ms,
          correctCount: p.correct_count,
          wrongCount: p.wrong_count,
          unansweredCount: p.unanswered_count,
          finished: p.finished_at_ms !== null,
        })),
        maxTeamPossibleScoreMilliPerPlayer,
      });
      winnerTeamId = tugOfWarOutcome.winnerTeamId;
    }

    return {
      summary: {
        matchId: state.match_id,
        title: state.title,
        gameType: state.game_type,
        mode: state.mode,
        ...(tugOfWarOutcome ? { tugOfWarOutcome, winnerTeamId } : {}),
        resultRevealPolicy: state.result_reveal_policy,
        resultsPublished: state.results_published === 1,
        ...(state.results_published_at_ms !== null
          ? { resultsPublishedAt: new Date(state.results_published_at_ms).toISOString() }
          : {}),
        publishedVersion: state.published_version,
        questionCount: questions.length,
        createdByAdminId: state.created_by_admin_id,
        createdAt: new Date(state.created_at_ms).toISOString(),
        completedAt: completedAtIso,
      },
      questions: snapshotQuestions,
      participants: participants.map((p) => ({
        matchId: state.match_id,
        participantId: p.participant_id,
        displayName: p.display_name,
        studentId: p.student_id,
        ...(p.team_id ? { teamId: p.team_id } : {}),
        scoreMilli: p.score_milli,
        totalAnswerTimeMs: p.total_answer_time_ms,
        correctCount: p.correct_count,
        wrongCount: p.wrong_count,
        unansweredCount: p.unanswered_count,
        visibilityChangeCount: p.visibility_change_count,
        joinedAt: new Date(p.joined_at_ms).toISOString(),
        finishedAt: new Date(p.finished_at_ms ?? state.completed_at_ms ?? Date.now()).toISOString(),
        matchCompletedAt: completedAtIso,
      })),
      answersByParticipantId,
      workerId: `gameroom_${state.match_id}`.slice(0, 64),
    };
  }

  private buildReconnectSnapshot(
    role: SessionRole,
    principalId: string,
    nowMs: number,
  ): Extract<ServerWsMessage, { type: 'reconnect.snapshot' }> {
    const state = this.getMatchStateOrThrow();
    const round = this.getActiveRound();
    let currentQuestionRow =
      state.game_type === 'TUG_OF_WAR'
        ? null
        : state.current_question_index >= 0
          ? this.getQuestionByIndex(state.current_question_index)
          : null;

    const revealScores = role === 'HOST' || this.canRevealScoresToPlayer(state);
    const revealAnswers = role === 'HOST' || this.canRevealAnswersToPlayer(state);

    let myParticipant: PublicParticipantView | null = null;
    let myAcceptedAnswer: Extract<
      ServerWsMessage,
      { type: 'reconnect.snapshot' }
    >['myAcceptedAnswerForActiveRound'] = null;

    if (role === 'PLAYER') {
      const pRows = this.sql
        .exec<ParticipantRow>('SELECT * FROM participants WHERE participant_id = ?', principalId)
        .toArray();
      if (pRows.length > 0) {
        const participant = pRows[0];
        myParticipant = toPublicParticipant(participant, true, revealScores);
        if (state.game_type === 'TUG_OF_WAR' && round && state.status !== 'CREATED' && state.status !== 'LOBBY') {
          const questionOrder = participant.question_order_json
            ? (JSON.parse(participant.question_order_json) as string[])
            : [];
          if (participant.current_step_index < questionOrder.length) {
            currentQuestionRow = this.getQuestionById(questionOrder[participant.current_step_index]);
          }
        }
      }
      if (round) {
        const targetQuestionId = currentQuestionRow?.question_id ?? round.question_id;
        const aRows = this.sql
          .exec<AcceptedAnswerRow>(
            'SELECT * FROM accepted_answers WHERE participant_id = ? AND question_id = ?',
            principalId,
            targetQuestionId,
          )
          .toArray();
        if (aRows.length > 0) {
          const ans = aRows[0];
          myAcceptedAnswer = {
            questionId: ans.question_id,
            selectedOptionId: ans.selected_option_id,
            acceptedAtMs: ans.accepted_at_ms,
            answerDurationMs: ans.answer_duration_ms,
            ...(revealAnswers
              ? { isCorrect: ans.is_correct === 1, scoreDeltaMilli: ans.score_delta_milli }
              : {}),
          };
        }
      }
    }

    const activeRoundView = round
      ? {
          questionIndex: round.question_index,
          questionId: round.question_id,
          roundStatus: round.round_status,
          startedAtMs: round.started_at_ms,
          deadlineAtMs: round.deadline_at_ms,
          remainingMs:
            round.round_status === 'ACTIVE'
              ? state.status === 'PAUSED' || state.status === 'INTERRUPTED'
                ? Math.max(0, round.remaining_ms_on_pause ?? 0)
                : round.deadline_at_ms !== null
                  ? computeRemainingMs(nowMs, round.deadline_at_ms)
                  : 0
              : 0,
        }
      : null;

    const leaderboard =
      role === 'HOST'
        ? this.buildLeaderboard(true)
        : revealScores && state.status !== 'CREATED' && state.status !== 'LOBBY'
          ? state.result_reveal_policy === 'WINNERS_ONLY'
            ? this.buildLeaderboard(true).filter((entry) => entry.rank <= 3)
            : this.buildLeaderboard(true).slice(0, MAX_PLAYER_LEADERBOARD_ENTRIES)
          : [];

    const tugState =
      state.game_type === 'TUG_OF_WAR' &&
      (role === 'HOST' || (revealScores && state.status !== 'CREATED' && state.status !== 'LOBBY'))
        ? this.buildTugLiveState(state)
        : undefined;

    return {
      protocolVersion: WS_PROTOCOL_VERSION,
      messageId: generateSafeId('msg', 6),
      matchId: state.match_id,
      type: 'reconnect.snapshot',
      eventSeq: state.event_seq,
      role,
      principalId,
      matchStatus: state.status,
      interruptedReason: state.interrupted_reason,
      resultsPublished: state.results_published === 1,
      currentQuestion: currentQuestionRow ? toPublicQuestion(currentQuestionRow) : null,
      activeRound: activeRoundView,
      myParticipant,
      myAcceptedAnswerForActiveRound: myAcceptedAnswer,
      leaderboard,
      ...(tugState ? { tugState } : {}),
      serverNowMs: nowMs,
    };
  }

  private broadcastMessage(message: ServerWsMessage, filterRole?: SessionRole): void {
    const serialized = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WebSocketSessionAttachment | null;
      if (!att?.authenticated) {
        continue;
      }
      if (filterRole && att.role !== filterRole) {
        continue;
      }
      try {
        ws.send(serialized);
      } catch {
        // Ignore stale closing sockets; webSocketClose/webSocketError cleans up.
      }
    }
  }

  private sendWs(ws: WebSocket, message: ServerWsMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // Ignore closing/disconnected socket errors safely.
    }
  }

  private broadcastServerMessageWithPrivacy(msg: ServerWsMessage, state: MatchStateRow): void {
    if (msg.type === 'match.state' && state.game_type === 'TUG_OF_WAR') {
      const tugState = this.buildTugLiveState(state);
      const hostMsg: ServerWsMessage = tugState ? { ...msg, tugState } : msg;
      this.broadcastMessage(hostMsg, 'HOST');
      const playerMsg: ServerWsMessage =
        this.canRevealScoresToPlayer(state) && tugState ? { ...msg, tugState } : msg;
      this.broadcastMessage(playerMsg, 'PLAYER');
      return;
    }
    this.broadcastMessage(msg);
  }

  private sendToPrincipal(
    role: SessionRole,
    principalId: string,
    message: ServerWsMessage,
  ): void {
    const serialized = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WebSocketSessionAttachment | null;
      if (!att?.authenticated || att.role !== role || att.principalId !== principalId) {
        continue;
      }
      try {
        ws.send(serialized);
      } catch {
        // Ignore stale closing sockets.
      }
    }
  }

  private async rescheduleNextAlarm(nowMs: number): Promise<void> {
    const candidates: number[] = [];

    const stateRows = this.sql
      .exec<MatchStateRow>('SELECT * FROM match_state WHERE id = 1')
      .toArray();
    if (stateRows.length > 0) {
      const state = stateRows[0];
      if (state.status === 'IN_PROGRESS') {
        const round = this.getActiveRound();
        if (round && round.round_status === 'ACTIVE' && round.deadline_at_ms !== null) {
          candidates.push(round.deadline_at_ms);
        }
        if (state.match_deadline_at_ms !== null) {
          candidates.push(state.match_deadline_at_ms);
        }
      }
      if (state.coordinator_sync_pending === 1) {
        candidates.push(nowMs + 2_000);
      }
    }

    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WebSocketSessionAttachment | null;
      if (att && !att.authenticated && att.authDeadlineMs !== undefined) {
        candidates.push(att.authDeadlineMs);
      }
    }

    const outboxRows = this.sql
      .exec<OutboxRow>('SELECT * FROM archive_outbox WHERE id = 1')
      .toArray();
    if (outboxRows.length > 0) {
      const ob = outboxRows[0];
      if (ob.status === 'PENDING' || ob.status === 'RETRY_PENDING') {
        candidates.push(ob.next_retry_at_ms ?? nowMs + 500);
      }
      if (ob.publish_sync_status === 'PENDING') {
        candidates.push(ob.publish_next_retry_at_ms ?? nowMs + 500);
      }
    }

    if (candidates.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }

    const earliest = Math.min(...candidates);
    await this.ctx.storage.setAlarm(Math.max(nowMs + 1, earliest));
  }

  private async syncCoordinatorBestEffort(params: {
    readonly matchId: string;
    readonly status: MatchStatus;
    readonly updatedAtMs: number;
    readonly endedAtMs?: number | null;
  }): Promise<boolean> {
    try {
      const coordNs = this.env.GAME_COORDINATOR as unknown as DurableObjectNamespace<GameCoordinator>;
      const stub = coordNs.getByName('global');
      await stub.syncMatchStatus(params);
      this.sql.exec('UPDATE match_state SET coordinator_sync_pending = 0 WHERE id = 1');
      return true;
    } catch {
      this.sql.exec('UPDATE match_state SET coordinator_sync_pending = 1 WHERE id = 1');
      return false;
    }
  }

  /**
   * Initializes immutable match metadata and question snapshot once.
   */
  public async initializeMatch(params: {
    readonly matchId: string;
    readonly adminId: string;
    readonly payload: CreateMatchPayload;
  }): Promise<{ readonly initialized: true; readonly matchId: string }> {
    const nowMs = Date.now();

    const orderedQuestions = [...params.payload.questions].sort(
      (a, b) => a.orderIndex - b.orderIndex,
    );
    const seenQIds = new Set<string>();
    const seenOrderIdx = new Set<number>();

    for (let i = 0; i < orderedQuestions.length; i++) {
      const q = orderedQuestions[i];
      if (seenQIds.has(q.questionId)) {
        throw new GameRoomError('DUPLICATE_QUESTION_ID', `Duplicate questionId: ${q.questionId}`, 400);
      }
      if (seenOrderIdx.has(q.orderIndex)) {
        throw new GameRoomError('DUPLICATE_ORDER_INDEX', `Duplicate orderIndex: ${q.orderIndex}`, 400);
      }
      const qType = q.questionType ?? 'MULTIPLE_CHOICE';
      if (qType === 'MULTIPLE_CHOICE') {
        if (q.options.length < 2) {
          throw new GameRoomError(
            'INVALID_QUESTION_OPTIONS',
            `Multiple choice question "${q.questionId}" requires at least 2 options`,
            400,
          );
        }
        if (!q.options.some((o) => o.optionId === q.correctOptionId)) {
          throw new GameRoomError(
            'INVALID_CORRECT_OPTION',
            `correctOptionId "${q.correctOptionId}" not present in options for "${q.questionId}"`,
            400,
          );
        }
      } else {
        const accepted = (q.acceptedAnswers && q.acceptedAnswers.length > 0
          ? q.acceptedAnswers
          : [q.correctOptionId]
        )
          .map((a) => a.trim())
          .filter((a) => a.length > 0);
        if (accepted.length === 0) {
          throw new GameRoomError(
            'INVALID_EXACT_MATCH_ANSWER',
            `Exact-match question "${q.questionId}" requires at least one non-empty accepted answer`,
            400,
          );
        }
      }
      seenQIds.add(q.questionId);
      seenOrderIdx.add(q.orderIndex);
    }

    let resolvedOfficialTimeLimitSec: OfficialLiveQuizTimerSec | null = null;
    let resolvedMaxParticipants: number;
    let resolvedCustomConfig: CustomQuizRulesConfig;
    try {
      if (params.payload.gameType === 'TUG_OF_WAR') {
        if ((params.payload.config?.questionDistributionMode ?? 'SHARED_SET') === 'UNIQUE_PER_PLAYER' && params.payload.mode !== 'CUSTOM') {
          throw new GameRoomError('OFFICIAL_RULES_LOCKED', 'Unique question allocation changes the official PDF rule that every player answers every question. Select Custom Mode to use it.', 400);
        }
        const tugRules = resolveTugOfWarMatchRules(params.payload);
        resolvedMaxParticipants = tugRules.maxTotalPlayers;
        resolvedCustomConfig = {
          scoringProfile:
            params.payload.mode === 'CUSTOM'
              ? (params.payload.config?.customConfig?.scoringProfile ?? 'ACCURACY_ONLY')
              : 'OFFICIAL_PDF',
          negativeMarkingMilli:
            params.payload.mode === 'CUSTOM' &&
            params.payload.config?.customConfig?.scoringProfile === 'ACCURACY_NEGATIVE'
              ? (params.payload.config.customConfig.negativeMarkingMilli ?? 0)
              : 0,
          allowAnswerChange: false,
          allowCustomNavigation: false,
          wholeQuizTimerSec:
            params.payload.mode === 'CUSTOM'
              ? (params.payload.config?.customConfig?.wholeQuizTimerSec ?? null)
              : null,
          maxParticipants: tugRules.maxTotalPlayers,
        };
      } else {
        const liveRules = resolveLiveQuizMatchRules(params.payload);
        resolvedOfficialTimeLimitSec = liveRules.officialTimeLimitSec;
        resolvedMaxParticipants = liveRules.maxParticipants;
        resolvedCustomConfig = liveRules.custom;
      }
    } catch (err) {
      if (err instanceof RuleValidationError) {
        throw new GameRoomError(err.code, err.message, err.status);
      }
      throw err;
    }

    const usePermanentStudentRegistry = Boolean(
      params.payload.config?.usePermanentStudentRegistry,
    );
    const config: MatchConfigJson = {
      defaultRoundGraceMs: params.payload.config?.defaultRoundGraceMs ?? DEFAULT_DEADLINE_GRACE_MS,
      reconnectTokenTtlMs:
        params.payload.config?.reconnectTokenTtlMs ?? DEFAULT_RECONNECT_TOKEN_TTL_MS,
      sessionTokenTtlMs:
        params.payload.config?.sessionTokenTtlMs ?? DEFAULT_SESSION_TOKEN_TTL_MS,
      staleInterruptionThresholdMs:
        params.payload.config?.staleInterruptionThresholdMs ??
        DEFAULT_STALE_INTERRUPTION_THRESHOLD_MS,
      unauthHandshakeTimeoutMs:
        params.payload.config?.unauthHandshakeTimeoutMs ?? DEFAULT_UNAUTH_HANDSHAKE_TIMEOUT_MS,
      leaderboardCoalesceMs:
        params.payload.config?.leaderboardCoalesceMs ?? DEFAULT_LEADERBOARD_COALESCE_MS,
      maxArchiveAttempts:
        params.payload.config?.maxArchiveAttempts ?? DEFAULT_MAX_ARCHIVE_ATTEMPTS,
      httpRateLimitMaxRequests:
        params.payload.config?.httpRateLimitMaxRequests ?? DEFAULT_HTTP_RATE_LIMIT_MAX,
      httpRateLimitWindowMs:
        params.payload.config?.httpRateLimitWindowMs ?? DEFAULT_HTTP_RATE_LIMIT_WINDOW_MS,
      officialTimeLimitSec: resolvedOfficialTimeLimitSec,
      maxParticipants: resolvedMaxParticipants,
      questionDistributionMode: params.payload.config?.questionDistributionMode ?? 'SHARED_SET',
      jumbleQuestions: Boolean(params.payload.config?.jumbleQuestions),
      requireRosterVerification: Boolean(
        params.payload.config?.requireRosterVerification || usePermanentStudentRegistry,
      ),
      usePermanentStudentRegistry,
      customConfig: resolvedCustomConfig,
    };

    const authorizedRoster = params.payload.config?.authorizedRoster ?? [];
    if (
      config.requireRosterVerification &&
      authorizedRoster.length === 0 &&
      !config.usePermanentStudentRegistry
    ) {
      throw new GameRoomError(
        'ROSTER_REQUIRED',
        'Authorized student roster entries are required when roster verification is enabled',
        400,
      );
    }

    const persistedQuestions = config.jumbleQuestions
      ? shuffleQuestionOrderCrypto(orderedQuestions)
      : orderedQuestions;

    this.ctx.storage.transactionSync(() => {
      const existing = this.sql
        .exec<MatchStateRow>('SELECT * FROM match_state WHERE id = 1')
        .toArray();
      if (existing.length > 0) {
        if (existing[0].match_id !== params.matchId) {
          throw new GameRoomError('MATCH_ID_MISMATCH', 'Room already bound to a different matchId', 409);
        }
        return;
      }

      this.sql.exec(
        `INSERT INTO match_state (
          id, match_id, title, game_type, mode, status, result_reveal_policy,
          results_published, published_version, created_by_admin_id, created_at_ms,
          event_seq, current_question_index, config_json
        ) VALUES (1, ?, ?, ?, ?, 'CREATED', ?, 0, 0, ?, ?, 1, -1, ?)`,
        params.matchId,
        params.payload.title,
        params.payload.gameType,
        params.payload.mode,
        params.payload.resultRevealPolicy,
        params.adminId,
        nowMs,
        JSON.stringify(config),
      );

      for (let i = 0; i < persistedQuestions.length; i++) {
        const q = persistedQuestions[i];
        const qType = q.questionType ?? 'MULTIPLE_CHOICE';
        const acceptedAnswers =
          qType === 'EXACT_MATCH'
            ? (q.acceptedAnswers && q.acceptedAnswers.length > 0
                ? q.acceptedAnswers
                : [q.correctOptionId]
              )
                .map((a) => a.trim())
                .filter((a) => a.length > 0)
            : null;
        this.sql.exec(
          `INSERT INTO match_questions (
            question_index, question_id, question_type, topic, prompt, options_json,
            correct_option_id, accepted_answers_json, explanation, time_limit_sec, base_points
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          i,
          q.questionId,
          qType,
          q.topic?.trim() || null,
          q.prompt,
          JSON.stringify(qType === 'EXACT_MATCH' ? [] : q.options),
          qType === 'EXACT_MATCH' ? (acceptedAnswers?.[0] ?? q.correctOptionId.trim()) : q.correctOptionId,
          acceptedAnswers ? JSON.stringify(acceptedAnswers) : null,
          q.explanation,
          q.timeLimitSec,
          q.basePoints,
        );
      }

      if (config.requireRosterVerification && authorizedRoster.length > 0) {
        const seenRosterIds = new Set<string>();
        for (const entry of authorizedRoster) {
          const normalizedId = entry.studentId.trim().toUpperCase();
          if (seenRosterIds.has(normalizedId)) {
            throw new GameRoomError(
              'DUPLICATE_ROSTER_STUDENT_ID',
              `Authorized roster contains duplicate Student ID "${normalizedId}"`,
              400,
            );
          }
          seenRosterIds.add(normalizedId);
          this.sql.exec(
            `INSERT INTO match_roster (student_id, full_name, roll_number, branch, section, verified_participant_id)
             VALUES (?, ?, ?, ?, ?, NULL)`,
            normalizedId,
            entry.fullName.trim(),
            entry.rollNumber?.trim() || null,
            entry.branch?.trim() || null,
            entry.section?.trim() || null,
          );
        }
      }

      this.sql.exec(
        'INSERT INTO match_events (seq, event_type, payload_json, created_at_ms) VALUES (1, ?, ?, ?)',
        'match.created',
        JSON.stringify({ matchId: params.matchId, status: 'CREATED' }),
        nowMs,
      );
      this.saveRecoverySnapshotInTx(1, 'CREATED', nowMs);
    });

    return { initialized: true, matchId: params.matchId };
  }

  private enforceHttpRateLimit(clientKey: string, scope: 'join' | 'reconnect'): void {
    const state = this.getMatchStateOrThrow();
    const config = this.getMatchConfig(state);
    const sig = `${config.httpRateLimitMaxRequests}:${config.httpRateLimitWindowMs}`;
    if (!this.httpRateLimiter || this.httpRateLimiterKeyConfig !== sig) {
      this.httpRateLimiter = new WindowRateLimiter(
        config.httpRateLimitMaxRequests,
        config.httpRateLimitWindowMs,
      );
      this.httpRateLimiterKeyConfig = sig;
    }
    if (!this.httpRateLimiter.allow(`${scope}:${clientKey}`, Date.now())) {
      throw new GameRoomError(
        'RATE_LIMITED',
        `Too many ${scope} requests; please retry shortly`,
        429,
      );
    }
  }

  private recordRejectedJoinAttempt(params: {
    readonly studentId: string;
    readonly displayName: string;
    readonly teamId?: string | null;
    readonly reasonCode: string;
    readonly message: string;
  }): void {
    try {
      this.sql.exec(
        `INSERT INTO join_attempts (student_id, display_name, team_id, reason_code, message, attempted_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)`,
        params.studentId.slice(0, 32),
        params.displayName.slice(0, 80),
        params.teamId ?? null,
        params.reasonCode,
        params.message.slice(0, 240),
        Date.now(),
      );
      this.sql.exec(
        `DELETE FROM join_attempts WHERE attempt_id NOT IN (
           SELECT attempt_id FROM join_attempts ORDER BY attempt_id DESC LIMIT 200
         )`,
      );
    } catch {
      // Never block error reporting if audit table insert fails.
    }
  }

  /**
   * Registers a student in the waiting room (`LOBBY`) with unique 7-character Student ID enforcement,
   * optional D1 permanent Student Registry or match-scoped roster verification, and opaque CSPRNG tokens.
   */
  public async joinParticipant(
    rawBody: unknown,
    clientKey = 'anonymous',
  ): Promise<{
    readonly matchId: string;
    readonly participantId: string;
    readonly displayName: string;
    readonly teamId?: 'A' | 'B';
    readonly sessionId: string;
    readonly sessionToken: string;
    readonly reconnectToken: string;
    readonly reconnectTokenExpiresAtMs: number;
    readonly matchStatus: MatchStatus;
  }> {
    this.enforceHttpRateLimit(clientKey, 'join');

    const preState = this.getMatchStateOrThrow();
    const preConfig = this.getMatchConfig(preState);
    const joinSchema =
      preConfig.requireRosterVerification || preConfig.usePermanentStudentRegistry
        ? RosterJoinMatchRequestSchema
        : JoinMatchRequestSchema;

    const rawIdForLog =
      rawBody && typeof rawBody === 'object' && 'studentId' in rawBody
        ? String((rawBody as { studentId?: unknown }).studentId ?? '').trim()
        : '';
    const rawNameForLog =
      rawBody && typeof rawBody === 'object' && 'displayName' in rawBody
        ? String((rawBody as { displayName?: unknown }).displayName ?? '').trim()
        : '';
    const rawTeamForLog =
      rawBody && typeof rawBody === 'object' && 'teamId' in rawBody
        ? String((rawBody as { teamId?: unknown }).teamId ?? '').trim() || null
        : null;

    const parsed = joinSchema.safeParse(rawBody);
    if (!parsed.success) {
      const hasStudentErr = parsed.error.issues.some((i) => i.path.includes('studentId'));
      const rollHint =
        hasStudentErr && /^\d{1,3}$/.test(rawIdForLog)
          ? ' Use your 7-character Student ID, not your class Roll Number.'
          : '';
      const code = hasStudentErr ? 'INVALID_STUDENT_ID_FORMAT' : 'VALIDATION_ERROR';
      const message = `${parsed.error.issues.map((i) => i.message).join('; ')}${rollHint}`;
      this.recordRejectedJoinAttempt({
        studentId: rawIdForLog || '(empty)',
        displayName: rawNameForLog || '(unnamed)',
        teamId: rawTeamForLog,
        reasonCode: code,
        message,
      });
      throw new GameRoomError(code, message, 400);
    }

    const normalizedStudentId = parsed.data.studentId.trim().toUpperCase();

    const state = preState;
    if (state.status !== 'LOBBY') {
      throw new GameRoomError(
        state.status === 'CREATED' ? 'REGISTRATION_LOCKED' : 'MATCH_CLOSED',
        `Cannot join match in status "${state.status}"`,
        409,
      );
    }

    if (state.game_type === 'LIVE_QUIZ' && parsed.data.teamId !== undefined) {
      throw new GameRoomError(
        'VALIDATION_ERROR',
        'Individual Live Quiz participants must not specify a teamId',
        400,
      );
    }

    const config = this.getMatchConfig(state);
    // Optional async lookup against permanent Cloudflare D1 Student Registry before entering SQLite transaction
    let d1StudentRecord: Awaited<ReturnType<typeof getStudentById>> = null;
    if (config.requireRosterVerification || this.env.STUDENT_REGISTRY) {
      const hasLocalRoster =
        this.sql.exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM match_roster').one().cnt > 0;
      if (config.usePermanentStudentRegistry || (!hasLocalRoster && this.env.STUDENT_REGISTRY)) {
        try {
          d1StudentRecord = await getStudentById(this.env, normalizedStudentId);
        } catch {
          d1StudentRecord = null;
        }
      }
    }

    const nowMs = Date.now();
    const participantId = generateSafeId('p', 8);
    const sessionId = generateSafeId('s', 8);
    const sessionToken = generateSecureToken(32);
    const reconnectToken = generateSecureToken(32);
    const [sessionTokenHash, reconnectTokenHash] = await Promise.all([
      sha256Hex(sessionToken),
      sha256Hex(reconnectToken),
    ]);
    const sessionTokenExpiresAtMs = nowMs + config.sessionTokenTtlMs;
    const reconnectTokenExpiresAtMs = nowMs + config.reconnectTokenTtlMs;

    let eventSeq = 0;
    let resolvedDisplayName = parsed.data.displayName.trim();
    let resolvedRollNumber: string | null = null;
    let resolvedBranch: string | null = null;
    let resolvedSection: string | null = null;
    let assignedTeamOut: 'A' | 'B' | null = null;
    let joinedParticipantHost: PublicParticipantView | null = null;
    let joinedParticipantPlayer: PublicParticipantView | null = null;

    const failJoin = (code: string, message: string, status: number): never => {
      this.recordRejectedJoinAttempt({
        studentId: normalizedStudentId,
        displayName: parsed.data.displayName || '(auto)',
        teamId: parsed.data.teamId ?? null,
        reasonCode: code,
        message,
      });
      throw new GameRoomError(code, message, status);
    };

    const matchesAuthorizedName = (inputName: string, officialName: string): boolean => {
      const normInputName = inputName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!normInputName) return true;
      const normRosterName = officialName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const rosterTokens = new Set(normRosterName.split(' ').filter((t) => t.length >= 2));
      const inputTokens = normInputName.split(' ').filter((t) => t.length >= 2);
      return (
        normInputName === normRosterName ||
        (inputTokens.length > 0 && inputTokens.every((t) => rosterTokens.has(t)))
      );
    };

    try {
      this.ctx.storage.transactionSync(() => {
        const freshState = this.getMatchStateOrThrow();
        if (freshState.status !== 'LOBBY') {
          throw new GameRoomError(
            freshState.status === 'CREATED' ? 'REGISTRATION_LOCKED' : 'MATCH_CLOSED',
            `Cannot join match in status "${freshState.status}"`,
            409,
          );
        }

        const currentCount = this.sql
          .exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM participants WHERE removed_at_ms IS NULL')
          .one().cnt;
        if (currentCount >= config.maxParticipants) {
          throw new GameRoomError(
            'MATCH_FULL',
            `Match has reached maximum participant limit (${config.maxParticipants})`,
            409,
          );
        }

        const dupStudent = this.sql
          .exec<{ participant_id: string }>(
            'SELECT participant_id FROM participants WHERE student_id = ?',
            normalizedStudentId,
          )
          .toArray();
        if (dupStudent.length > 0) {
          throw new GameRoomError(
            'DUPLICATE_STUDENT_ID',
            'A participant with this Student ID is already registered in this match',
            409,
          );
        }

        if (config.requireRosterVerification) {
          const localRosterCount = this.sql
            .exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM match_roster')
            .one().cnt;

          if (localRosterCount > 0) {
            const rosterRows = this.sql
              .exec<{
                student_id: string;
                full_name: string;
                roll_number: string | null;
                branch: string | null;
                section: string | null;
                verified_participant_id: string | null;
              }>(
                'SELECT student_id, full_name, roll_number, branch, section, verified_participant_id FROM match_roster WHERE student_id = ?',
                normalizedStudentId,
              )
              .toArray();
            if (rosterRows.length === 0) {
              throw new GameRoomError(
                'ROSTER_NOT_AUTHORIZED',
                'Student ID was not found on the authorized roster for this competition',
                403,
              );
            }
            const rosterEntry = rosterRows[0];
            if (rosterEntry.verified_participant_id) {
              throw new GameRoomError(
                'DUPLICATE_STUDENT_ID',
                'This authorized Student ID has already checked in',
                409,
              );
            }
            if (!matchesAuthorizedName(parsed.data.displayName, rosterEntry.full_name)) {
              throw new GameRoomError(
                'ROSTER_NAME_MISMATCH',
                'Display name does not match the authorized student roster record for that Student ID',
                403,
              );
            }
            resolvedDisplayName = rosterEntry.full_name.slice(0, 48);
            resolvedRollNumber = rosterEntry.roll_number;
            resolvedBranch = rosterEntry.branch;
            resolvedSection = rosterEntry.section;
            this.sql.exec(
              'UPDATE match_roster SET verified_participant_id = ? WHERE student_id = ?',
              participantId,
              normalizedStudentId,
            );
          } else {
            if (!d1StudentRecord) {
              throw new GameRoomError(
                'ROSTER_NOT_AUTHORIZED',
                'Student ID was not found in the permanent campus Student Registry',
                403,
              );
            }
            if (!d1StudentRecord.isActive) {
              throw new GameRoomError(
                'STUDENT_INACTIVE',
                'This Student ID is currently marked inactive in the Student Registry',
                403,
              );
            }
            if (!matchesAuthorizedName(parsed.data.displayName, d1StudentRecord.fullName)) {
              throw new GameRoomError(
                'ROSTER_NAME_MISMATCH',
                'Entered name does not match the registered student record for that Student ID',
                403,
              );
            }
            resolvedDisplayName = d1StudentRecord.fullName.slice(0, 48);
            resolvedRollNumber = d1StudentRecord.rollNumber ?? null;
            resolvedBranch = d1StudentRecord.branch ?? null;
            resolvedSection = d1StudentRecord.section ?? null;
          }
        } else {
          if (!resolvedDisplayName) {
            if (d1StudentRecord?.isActive) {
              resolvedDisplayName = d1StudentRecord.fullName.slice(0, 48);
            } else {
              throw new GameRoomError('VALIDATION_ERROR', 'Display name is required', 400);
            }
          }
          if (d1StudentRecord) {
            resolvedRollNumber = d1StudentRecord.rollNumber ?? null;
            resolvedBranch = d1StudentRecord.branch ?? null;
            resolvedSection = d1StudentRecord.section ?? null;
          }
        }

        let assignedTeamId: 'A' | 'B' | null = parsed.data.teamId ?? null;
        let questionOrderJson: string | null = null;
        if (freshState.game_type === 'TUG_OF_WAR') {
          const teamCountRow = this.sql
            .exec<{ cnt: number }>(
              'SELECT COUNT(*) AS cnt FROM participants WHERE team_id = ? AND removed_at_ms IS NULL',
              parsed.data.teamId ?? '',
            )
            .one();
          try {
            assignedTeamId = validateTugTeamJoin({
              teamId: parsed.data.teamId,
              currentTeamCount: teamCountRow.cnt,
            });
          } catch (err) {
            if (err instanceof RuleValidationError) {
              throw new GameRoomError(err.code, err.message, err.status);
            }
            throw err;
          }
          const orderedQuestionIds = this.sql
            .exec<{ question_id: string }>(
              'SELECT question_id FROM match_questions ORDER BY question_index ASC',
            )
            .toArray()
            .map((q) => q.question_id);
          if (config.questionDistributionMode === 'SHARED_SET') {
            const shuffledOrder = generateTugParticipantQuestionOrder({
              matchId: freshState.match_id,
              participantId,
              orderedQuestionIds,
            });
            questionOrderJson = JSON.stringify(shuffledOrder);
          }
        }
        assignedTeamOut = assignedTeamId;

        this.sql.exec(
          `INSERT INTO participants (
            participant_id, display_name, student_id, team_id,
            score_milli, total_answer_time_ms, correct_count, wrong_count,
            unanswered_count, visibility_change_count, ready, joined_at_ms,
            question_order_json, current_step_index, roll_number, branch, section
          ) VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?, ?, 0, ?, ?, ?)`,
          participantId,
          resolvedDisplayName,
          normalizedStudentId,
          assignedTeamId,
          nowMs,
          questionOrderJson,
          resolvedRollNumber,
          resolvedBranch,
          resolvedSection,
        );

        this.sql.exec(
          `INSERT INTO sessions (
            session_id, role, principal_id, session_token_hash, session_token_expires_at_ms,
            reconnect_token_hash, reconnect_token_expires_at_ms, connected, last_seen_at_ms, created_at_ms
          ) VALUES (?, 'PLAYER', ?, ?, ?, ?, ?, 0, ?, ?)`,
          sessionId,
          participantId,
          sessionTokenHash,
          sessionTokenExpiresAtMs,
          reconnectTokenHash,
          reconnectTokenExpiresAtMs,
          nowMs,
          nowMs,
        );

        eventSeq = this.appendEventInTx(
          'player.joined',
          { participantId, displayName: resolvedDisplayName },
          nowMs,
        );

        joinedParticipantHost = {
          participantId,
          displayName: resolvedDisplayName,
          teamId: assignedTeamId,
          scoreMilli: 0,
          totalAnswerTimeMs: 0,
          correctCount: 0,
          wrongCount: 0,
          unansweredCount: 0,
          connected: false,
        };
        joinedParticipantPlayer = {
          participantId,
          displayName: resolvedDisplayName,
          teamId: assignedTeamId,
          scoreMilli: this.canRevealScoresToPlayer(freshState) ? 0 : null,
          totalAnswerTimeMs: this.canRevealScoresToPlayer(freshState) ? 0 : null,
          correctCount: this.canRevealScoresToPlayer(freshState) ? 0 : null,
          wrongCount: this.canRevealScoresToPlayer(freshState) ? 0 : null,
          unansweredCount: this.canRevealScoresToPlayer(freshState) ? 0 : null,
          connected: false,
        };
      });
    } catch (err) {
      if (err instanceof GameRoomError) {
        failJoin(err.code, err.message.replace(/^\[[A-Z0-9_]+:\d{3}\]\s*/, ''), err.statusCode);
      }
      throw err;
    }

    this.broadcastMessage(
      {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: state.match_id,
        type: 'player.joined',
        eventSeq,
        participant: joinedParticipantHost!,
      },
      'HOST',
    );
    if (state.game_type === 'TUG_OF_WAR') {
      this.broadcastMessage(
        {
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: generateSafeId('msg', 6),
          matchId: state.match_id,
          type: 'player.joined',
          eventSeq,
          participant: joinedParticipantPlayer!,
        },
        'PLAYER',
      );
    }

    return {
      matchId: state.match_id,
      participantId,
      displayName: resolvedDisplayName,
      ...(assignedTeamOut ? { teamId: assignedTeamOut } : {}),
      sessionId,
      sessionToken,
      reconnectToken,
      reconnectTokenExpiresAtMs,
      matchStatus: 'LOBBY',
    };
  }

  /**
   * Issues a HOST WebSocket session for an authorized admin (supports host browser refresh).
   */
  public async createHostSession(adminId: string): Promise<{
    readonly matchId: string;
    readonly sessionId: string;
    readonly sessionToken: string;
    readonly reconnectToken: string;
    readonly reconnectTokenExpiresAtMs: number;
    readonly matchStatus: MatchStatus;
  }> {
    const state = this.getMatchStateOrThrow();
    const config = this.getMatchConfig(state);
    const nowMs = Date.now();
    const sessionId = generateSafeId('h', 8);
    const sessionToken = generateSecureToken(32);
    const reconnectToken = generateSecureToken(32);
    const [sessionTokenHash, reconnectTokenHash] = await Promise.all([
      sha256Hex(sessionToken),
      sha256Hex(reconnectToken),
    ]);
    const sessionTokenExpiresAtMs = nowMs + config.sessionTokenTtlMs;
    const reconnectTokenExpiresAtMs = nowMs + config.reconnectTokenTtlMs;

    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        `INSERT INTO sessions (
          session_id, role, principal_id, session_token_hash, session_token_expires_at_ms,
          reconnect_token_hash, reconnect_token_expires_at_ms, connected, last_seen_at_ms, created_at_ms
        ) VALUES (?, 'HOST', ?, ?, ?, ?, ?, 0, ?, ?)`,
        sessionId,
        adminId,
        sessionTokenHash,
        sessionTokenExpiresAtMs,
        reconnectTokenHash,
        reconnectTokenExpiresAtMs,
        nowMs,
        nowMs,
      );
    });

    return {
      matchId: state.match_id,
      sessionId,
      sessionToken,
      reconnectToken,
      reconnectTokenExpiresAtMs,
      matchStatus: state.status,
    };
  }

  /**
   * Revokes a participant or host session and disconnects active WebSockets for that session.
   */
  public async revokeSession(params: {
    readonly adminId: string;
    readonly body: unknown;
  }): Promise<{ readonly revokedCount: number; readonly closedSockets: number }> {
    const parsed = RevokeSessionRequestSchema.safeParse(params.body);
    if (!parsed.success) {
      throw new GameRoomError(
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => i.message).join('; '),
        400,
      );
    }

    const state = this.getMatchStateOrThrow();
    const nowMs = Date.now();
    const revokedIds = new Set<string>();

    this.ctx.storage.transactionSync(() => {
      if (parsed.data.sessionId) {
        const rows = this.sql
          .exec<{ session_id: string }>(
            'SELECT session_id FROM sessions WHERE session_id = ? AND revoked_at_ms IS NULL',
            parsed.data.sessionId,
          )
          .toArray();
        for (const r of rows) {
          revokedIds.add(r.session_id);
        }
        this.sql.exec(
          'UPDATE sessions SET revoked_at_ms = ?, connected = 0 WHERE session_id = ? AND revoked_at_ms IS NULL',
          nowMs,
          parsed.data.sessionId,
        );
      } else if (parsed.data.participantId) {
        const rows = this.sql
          .exec<{ session_id: string }>(
            "SELECT session_id FROM sessions WHERE role = 'PLAYER' AND principal_id = ? AND revoked_at_ms IS NULL",
            parsed.data.participantId,
          )
          .toArray();
        for (const r of rows) {
          revokedIds.add(r.session_id);
        }
        this.sql.exec(
          "UPDATE sessions SET revoked_at_ms = ?, connected = 0 WHERE role = 'PLAYER' AND principal_id = ? AND revoked_at_ms IS NULL",
          nowMs,
          parsed.data.participantId,
        );
      }
      if (revokedIds.size > 0) {
        this.appendEventInTx(
          'session.revoked',
          { adminId: params.adminId, sessionCount: revokedIds.size },
          nowMs,
        );
      }
    });

    let closedSockets = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WebSocketSessionAttachment | null;
      if (att?.authenticated && revokedIds.has(att.sessionId)) {
        this.sendWs(ws, {
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: generateSafeId('msg', 6),
          matchId: state.match_id,
          type: 'error',
          code: 'SESSION_REVOKED',
          message: 'Session has been revoked by administrator',
          retryable: false,
        });
        try {
          ws.close(4003, 'Session revoked');
        } catch {
          // Ignore already closing socket.
        }
        closedSockets += 1;
      }
    }

    return { revokedCount: revokedIds.size, closedSockets };
  }

  public async removeWaitingRoomParticipant(params: {
    readonly adminId: string;
    readonly participantId: string;
  }): Promise<{ readonly removed: boolean; readonly closedSockets: number }> {
    const state = this.getMatchStateOrThrow();
    if (state.status !== 'LOBBY') {
      throw new GameRoomError('INVALID_MATCH_STATE', 'Participants can only be removed while the match is in the waiting room.', 409);
    }
    const nowMs = Date.now();
    const sessions = this.sql.exec<{ session_id: string }>(
      "SELECT session_id FROM sessions WHERE role = 'PLAYER' AND principal_id = ? AND revoked_at_ms IS NULL",
      params.participantId,
    ).toArray();
    if (this.sql.exec<{ participant_id: string }>(
      'SELECT participant_id FROM participants WHERE participant_id = ? AND removed_at_ms IS NULL',
      params.participantId,
    ).toArray().length === 0) {
      throw new GameRoomError('NOT_FOUND', 'Active waiting-room participant not found.', 404);
    }
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('UPDATE participants SET removed_at_ms = ?, removed_by_admin_id = ?, ready = 0 WHERE participant_id = ? AND removed_at_ms IS NULL',
        nowMs, params.adminId, params.participantId);
      this.sql.exec("UPDATE sessions SET revoked_at_ms = ?, connected = 0 WHERE role = 'PLAYER' AND principal_id = ? AND revoked_at_ms IS NULL",
        nowMs, params.participantId);
      const seq = this.appendEventInTx('player.removed', { adminId: params.adminId, participantId: params.participantId }, nowMs);
      this.broadcastLobbySnapshots(state, seq, true);
    });
    let closedSockets = 0;
    const revokedIds = new Set(sessions.map((s) => s.session_id));
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as WebSocketSessionAttachment | null;
      if (attachment?.authenticated && revokedIds.has(attachment.sessionId)) {
        this.sendWs(ws, { protocolVersion: WS_PROTOCOL_VERSION, messageId: generateSafeId('msg', 6),
          matchId: state.match_id, type: 'error', code: 'SESSION_REVOKED',
          message: 'You were removed from this waiting room by the administrator.', retryable: false });
        try { ws.close(4003, 'Removed from waiting room'); } catch { /* already closed */ }
        closedSockets += 1;
      }
    }
    return { removed: true, closedSockets };
  }

  public async restoreWaitingRoomParticipant(params: {
    readonly adminId: string;
    readonly participantId: string;
  }): Promise<{ readonly restored: boolean }> {
    const state = this.getMatchStateOrThrow();
    if (state.status !== 'LOBBY') {
      throw new GameRoomError('INVALID_MATCH_STATE', 'Participants can only be restored while the match is in the waiting room.', 409);
    }
    const nowMs = Date.now();
    const exists = this.sql.exec<{ participant_id: string }>(
      'SELECT participant_id FROM participants WHERE participant_id = ? AND removed_at_ms IS NOT NULL',
      params.participantId,
    ).toArray().length > 0;
    if (!exists) throw new GameRoomError('NOT_FOUND', 'Removed participant not found.', 404);
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('UPDATE participants SET removed_at_ms = NULL, removed_by_admin_id = NULL WHERE participant_id = ?',
        params.participantId);
      // Restore is an explicit administrator action; previously issued credentials become valid again.
      this.sql.exec("UPDATE sessions SET revoked_at_ms = NULL, connected = 0 WHERE role = 'PLAYER' AND principal_id = ?",
        params.participantId);
      const seq = this.appendEventInTx('player.restored', { adminId: params.adminId, participantId: params.participantId }, nowMs);
      this.broadcastLobbySnapshots(state, seq, true);
    });
    return { restored: true };
  }

  /**
   * Validates a reconnect token and restores full match + participant snapshot.
   * Safe against duplicate concurrent/retried reconnect calls.
   */
  public async reconnectWithToken(
    rawBody: unknown,
    clientKey = 'anonymous',
  ): Promise<{
    readonly matchId: string;
    readonly sessionId: string;
    readonly role: SessionRole;
    readonly principalId: string;
    readonly sessionToken: string;
    readonly reconnectToken: string;
    readonly reconnectTokenExpiresAtMs: number;
    readonly snapshot: Extract<ServerWsMessage, { type: 'reconnect.snapshot' }>;
  }> {
    this.enforceHttpRateLimit(clientKey, 'reconnect');

    const parsed = ReconnectHttpRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new GameRoomError('INVALID_SESSION', 'Malformed reconnectToken', 401);
    }

    const state = this.getMatchStateOrThrow();
    const config = this.getMatchConfig(state);
    const nowMs = Date.now();
    const tokenHash = await sha256Hex(parsed.data.reconnectToken);
    const freshSessionToken = generateSecureToken(32);
    const freshSessionHash = await sha256Hex(freshSessionToken);
    const extendedSessionExpiry = nowMs + config.sessionTokenTtlMs;
    const extendedReconnectExpiry = nowMs + config.reconnectTokenTtlMs;

    const session = this.ctx.storage.transactionSync(() => {
      const rows = this.sql
        .exec<SessionRow>(
          'SELECT * FROM sessions WHERE reconnect_token_hash = ? AND revoked_at_ms IS NULL',
          tokenHash,
        )
        .toArray();
      if (rows.length === 0) {
        throw new GameRoomError('INVALID_SESSION', 'Unknown or revoked reconnect token', 401);
      }
      const s = rows[0];
      if (
        s.reconnect_token_expires_at_ms === null ||
        s.reconnect_token_expires_at_ms <= nowMs
      ) {
        throw new GameRoomError('INVALID_SESSION', 'Reconnect token expired', 401);
      }

      this.sql.exec(
        `UPDATE sessions
         SET session_token_hash = ?, session_token_expires_at_ms = ?,
             reconnect_token_expires_at_ms = ?, last_seen_at_ms = ?
         WHERE session_id = ?`,
        freshSessionHash,
        extendedSessionExpiry,
        extendedReconnectExpiry,
        nowMs,
        s.session_id,
      );

      return s;
    });

    const snapshot = this.buildReconnectSnapshot(session.role, session.principal_id, nowMs);
    return {
      matchId: state.match_id,
      sessionId: session.session_id,
      role: session.role,
      principalId: session.principal_id,
      sessionToken: freshSessionToken,
      reconnectToken: parsed.data.reconnectToken,
      reconnectTokenExpiresAtMs: extendedReconnectExpiry,
      snapshot,
    };
  }

  /**
   * Executes an idempotent, server-validated host lifecycle command inside an atomic SQLite transaction.
   */
  public async executeHostCommand(params: {
    readonly adminId: string;
    readonly command: HostLifecycleCommandInput;
    readonly remainderRotationOffset?: number;
  }): Promise<{
    readonly matchId: string;
    readonly status: MatchStatus;
    readonly eventSeq: number;
    readonly currentQuestionIndex: number;
    readonly completedAtMs: number | null;
    readonly serverNowMs: number;
    readonly idempotentReplay: boolean;
    readonly uniqueAllocationApplied?: boolean;
  }> {
    const parsedCmd = HostLifecycleCommandSchema.safeParse(params.command);
    if (!parsedCmd.success) {
      throw new GameRoomError(
        'VALIDATION_ERROR',
        parsedCmd.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        400,
      );
    }

    const cmd = parsedCmd.data;
    const cmdPayloadHash = await sha256Canonical(cmd);
    const nowMs = Date.now();
    const outgoingBroadcasts: ServerWsMessage[] = [];
    const directMessages: Array<{
      readonly role: SessionRole;
      readonly principalId: string;
      readonly message: ServerWsMessage;
    }> = [];
    let shouldScheduleAlarm = false;
    let shouldFlushLeaderboard = false;
    let shouldFlushOutboxImmediately = false;

    const result = this.ctx.storage.transactionSync(() => {
      const idemRows = this.sql
        .exec<{ result_json: string; payload_hash: string | null }>(
          `SELECT result_json, payload_hash FROM idempotency_records
           WHERE scope = 'HOST_COMMAND' AND principal_id = ? AND idempotency_key = ?`,
          params.adminId,
          cmd.commandId,
        )
        .toArray();

      if (idemRows.length > 0) {
        if (idemRows[0].payload_hash && idemRows[0].payload_hash !== cmdPayloadHash) {
          throw new GameRoomError(
            'IDEMPOTENCY_KEY_CONFLICT',
            'commandId was already used with a different command payload',
            409,
          );
        }
        const cached = JSON.parse(idemRows[0].result_json) as {
          matchId: string;
          status: MatchStatus;
          eventSeq: number;
          currentQuestionIndex: number;
          completedAtMs: number | null;
          serverNowMs: number;
        };
        return {
          ...cached,
          idempotentReplay: true as const,
          flushLeaderboardForce: false,
          flushLeaderboardPlayers: false,
          latestStateForBroadcast: null as MatchStateRow | null,
        };
      }

      let shouldFlushLeaderboardForce = false;
      let shouldFlushLeaderboardPlayers = false;

      const state = this.getMatchStateOrThrow();
      const config = this.getMatchConfig(state);
      const seqCheck = assertEventSeqNotStale(state.event_seq, cmd.expectedEventSeq);
      if (!seqCheck.ok) {
        throw new GameRoomError('INVALID_COMMAND_VERSION', seqCheck.reason!, 409);
      }

      try {
        validateHostCommandRules({
          gameType: state.game_type,
          mode: state.mode,
          command: cmd.command,
          currentQuestionIndex: state.current_question_index,
          questionIndex: cmd.questionIndex,
          timeLimitSecOverride: cmd.timeLimitSecOverride,
          allowCustomNavigation: config.customConfig.allowCustomNavigation,
        });
      } catch (err) {
        if (err instanceof RuleValidationError) {
          throw new GameRoomError(err.code, err.message, err.status);
        }
        throw err;
      }

      let nextQuestionIndex = state.current_question_index;
      let completedAtMs = state.completed_at_ms;
      let uniqueAllocationApplied = false;
      const questionCount = this.getQuestionCount();

      const openRoundAt = (targetIndex: number): void => {
        if (targetIndex < 0 || targetIndex >= questionCount) {
          throw new GameRoomError(
            'NO_MORE_QUESTIONS',
            `Question index ${targetIndex} out of bounds (total=${questionCount})`,
            409,
          );
        }
        const q = this.getQuestionByIndex(targetIndex)!;
        const limitSec = cmd.timeLimitSecOverride ?? q.time_limit_sec;
        const deadlineAtMs = computeDeadlineMs(nowMs, limitSec);
        const existingRound = this.getActiveRound();
        const nextRoundVersion = (existingRound?.round_version ?? 0) + 1;

        this.sql.exec(
          `INSERT INTO active_round (
            id, question_index, question_id, round_status, started_at_ms,
            deadline_at_ms, remaining_ms_on_pause, closed_at_ms, round_version
          ) VALUES (1, ?, ?, 'ACTIVE', ?, ?, NULL, NULL, ?)
          ON CONFLICT(id) DO UPDATE SET
            question_index = excluded.question_index,
            question_id = excluded.question_id,
            round_status = 'ACTIVE',
            started_at_ms = excluded.started_at_ms,
            deadline_at_ms = excluded.deadline_at_ms,
            remaining_ms_on_pause = NULL,
            closed_at_ms = NULL,
            round_version = excluded.round_version`,
          targetIndex,
          q.question_id,
          nowMs,
          deadlineAtMs,
          nextRoundVersion,
        );

        nextQuestionIndex = targetIndex;
        shouldScheduleAlarm = true;

        const seq = this.appendEventInTx(
          'question.delivered',
          { questionIndex: targetIndex, questionId: q.question_id, deadlineAtMs },
          nowMs,
        );

        outgoingBroadcasts.push({
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: generateSafeId('msg', 6),
          matchId: state.match_id,
          type: 'question.delivered',
          eventSeq: seq,
          question: toPublicQuestion({ ...q, time_limit_sec: limitSec }),
          startedAtMs: nowMs,
          deadlineAtMs,
          serverNowMs: nowMs,
        });
      };

      switch (cmd.command) {
        case 'OPEN_LOBBY': {
          if (state.status !== 'CREATED') {
            throw new GameRoomError(
              'INVALID_STATE_TRANSITION',
              `Cannot open lobby from "${state.status}"`,
              409,
            );
          }
          this.sql.exec("UPDATE match_state SET status = 'LOBBY' WHERE id = 1");
          break;
        }

        case 'START_MATCH': {
          if (state.status !== 'LOBBY' && state.status !== 'CREATED') {
            throw new GameRoomError(
              'INVALID_STATE_TRANSITION',
              `Cannot start match from "${state.status}"`,
              409,
            );
          }
          if (state.game_type === 'TUG_OF_WAR') {
            const teamCounts = this.sql
              .exec<{ team_id: string | null; cnt: number }>(
                'SELECT team_id, COUNT(*) AS cnt FROM participants WHERE removed_at_ms IS NULL GROUP BY team_id',
              )
              .toArray();
            const teamACount = teamCounts.find((r) => r.team_id === 'A')?.cnt ?? 0;
            const teamBCount = teamCounts.find((r) => r.team_id === 'B')?.cnt ?? 0;
            try {
              validateTugTeamStartReadiness({ teamACount, teamBCount });
            } catch (err) {
              if (err instanceof RuleValidationError) {
                throw new GameRoomError(err.code, err.message, err.status);
              }
              throw err;
            }
            const allQuestions = this.sql
              .exec<QuestionRow>('SELECT * FROM match_questions ORDER BY question_index ASC')
              .toArray();
            const participantsForStart = this.sql
              .exec<ParticipantRow>('SELECT * FROM participants WHERE removed_at_ms IS NULL ORDER BY joined_at_ms ASC')
              .toArray();
            if (config.questionDistributionMode === 'UNIQUE_PER_PLAYER') {
              let allocationResult: ReturnType<typeof generateMirroredUniqueTugQuestionAllocations>;
              try {
                allocationResult = generateMirroredUniqueTugQuestionAllocations({
                  matchId: state.match_id,
                  participants: participantsForStart.map((p) => ({
                    participantId: p.participant_id,
                    teamId: p.team_id === 'B' ? 'B' : 'A',
                    joinedAtMs: p.joined_at_ms,
                  })),
                  orderedQuestionIds: allQuestions.map((q) => q.question_id),
                  remainderRotationOffset: params.remainderRotationOffset ?? 0,
                });
              } catch (err) {
                if (err instanceof RuleValidationError) {
                  throw new GameRoomError(err.code, err.message, err.status);
                }
                throw err;
              }
              for (const p of participantsForStart) {
                this.sql.exec(
                  'UPDATE participants SET question_order_json = ?, current_step_index = 0 WHERE participant_id = ?',
                  JSON.stringify(allocationResult.allocations[p.participant_id]),
                  p.participant_id,
                );
              }
              const nextConfig: MatchConfigJson = {
                ...config,
                uniqueAllocationSummary: allocationResult.summary,
              };
              this.sql.exec(
                'UPDATE match_state SET config_json = ? WHERE id = 1',
                JSON.stringify(nextConfig),
              );
              uniqueAllocationApplied = true;
            }
            const totalTimeLimitSec =
              state.mode === 'CUSTOM' && config.customConfig.wholeQuizTimerSec
                ? config.customConfig.wholeQuizTimerSec
                : allQuestions.reduce((sum, q) => sum + q.time_limit_sec, 0);
            const firstQuestion = allQuestions[0];
            const deadlineAtMs = computeDeadlineMs(nowMs, totalTimeLimitSec);
            const tugMatchDeadline =
              state.mode === 'CUSTOM' && config.customConfig.wholeQuizTimerSec
                ? deadlineAtMs
                : null;
            const existingRound = this.getActiveRound();
            const nextRoundVersion = (existingRound?.round_version ?? 0) + 1;

            this.sql.exec(
              `UPDATE match_state
               SET status = 'IN_PROGRESS',
                   paused_at_ms = NULL,
                   started_at_ms = COALESCE(started_at_ms, ?),
                   match_deadline_at_ms = COALESCE(match_deadline_at_ms, ?)
               WHERE id = 1`,
              nowMs,
              tugMatchDeadline,
            );
            this.sql.exec(
              `INSERT INTO active_round (
                id, question_index, question_id, round_status, started_at_ms,
                deadline_at_ms, remaining_ms_on_pause, closed_at_ms, round_version
              ) VALUES (1, 0, ?, 'ACTIVE', ?, ?, NULL, NULL, ?)
              ON CONFLICT(id) DO UPDATE SET
                question_index = 0,
                question_id = excluded.question_id,
                round_status = 'ACTIVE',
                started_at_ms = excluded.started_at_ms,
                deadline_at_ms = excluded.deadline_at_ms,
                remaining_ms_on_pause = NULL,
                closed_at_ms = NULL,
                round_version = excluded.round_version`,
              firstQuestion.question_id,
              nowMs,
              deadlineAtMs,
              nextRoundVersion,
            );
            this.sql.exec(
              `UPDATE participants
               SET current_step_index = 0,
                   current_question_started_at_ms = ?,
                   finished_at_ms = NULL`,
              nowMs,
            );
            nextQuestionIndex = 0;
            shouldScheduleAlarm = true;
            shouldFlushLeaderboard = true;
            shouldFlushLeaderboardForce = true;
            shouldFlushLeaderboardPlayers = false;

            const deliverySeq = this.appendEventInTx(
              'question.delivered',
              {
                gameType: 'TUG_OF_WAR',
                totalQuestions: allQuestions.length,
                totalTimeLimitSec,
                deadlineAtMs,
              },
              nowMs,
            );
            const allParticipants = this.sql
              .exec<ParticipantRow>('SELECT * FROM participants WHERE removed_at_ms IS NULL ORDER BY joined_at_ms ASC')
              .toArray();
            for (const p of allParticipants) {
              const order = p.question_order_json
                ? (JSON.parse(p.question_order_json) as string[])
                : allQuestions.map((q) => q.question_id);
              const firstQId = order[0];
              const qRow = firstQId ? this.getQuestionById(firstQId) : firstQuestion;
              if (qRow) {
                directMessages.push({
                  role: 'PLAYER',
                  principalId: p.participant_id,
                  message: {
                    protocolVersion: WS_PROTOCOL_VERSION,
                    messageId: generateSafeId('msg', 6),
                    matchId: state.match_id,
                    type: 'question.delivered',
                    eventSeq: deliverySeq,
                    question: toPublicQuestion(qRow),
                    startedAtMs: nowMs,
                    deadlineAtMs,
                    serverNowMs: nowMs,
                  },
                });
              }
            }
            break;
          }

          const wholeQuizDeadline =
            state.mode === 'CUSTOM' && config.customConfig.wholeQuizTimerSec
              ? computeDeadlineMs(nowMs, config.customConfig.wholeQuizTimerSec)
              : null;
          this.sql.exec(
            `UPDATE match_state
             SET status = 'IN_PROGRESS',
                 started_at_ms = COALESCE(started_at_ms, ?),
                 match_deadline_at_ms = COALESCE(match_deadline_at_ms, ?)
             WHERE id = 1`,
            nowMs,
            wholeQuizDeadline,
          );
          const initialIndex = cmd.questionIndex ?? 0;
          openRoundAt(initialIndex);
          break;
        }

        case 'NEXT_QUESTION': {
          if (state.game_type === 'TUG_OF_WAR') {
            throw new GameRoomError(
              'INVALID_STATE_TRANSITION',
              'NEXT_QUESTION is not supported in Tug of War; participants advance through their shuffled queues independently',
              409,
            );
          }
          if (state.status !== 'IN_PROGRESS') {
            throw new GameRoomError(
              'INVALID_STATE_TRANSITION',
              `NEXT_QUESTION requires IN_PROGRESS, got "${state.status}"`,
              409,
            );
          }
          const currentRound = this.getActiveRound();
          if (currentRound && currentRound.round_status === 'ACTIVE') {
            this.sql.exec(
              "UPDATE active_round SET round_status = 'CLOSED', closed_at_ms = ? WHERE id = 1",
              nowMs,
            );
            if (state.mode === 'COMPETITION') {
              this.sql.exec(
                'UPDATE participants SET unanswered_count = MAX(0, ? - (correct_count + wrong_count))',
                currentRound.question_index + 1,
              );
            }
          }
          shouldFlushLeaderboard = true;
          shouldFlushLeaderboardForce = true;
          shouldFlushLeaderboardPlayers = true;
          const target = cmd.questionIndex ?? state.current_question_index + 1;
          openRoundAt(target);
          break;
        }

        case 'CLOSE_QUESTION': {
          if (state.status !== 'IN_PROGRESS') {
            throw new GameRoomError(
              'INVALID_STATE_TRANSITION',
              `CLOSE_QUESTION requires IN_PROGRESS, got "${state.status}"`,
              409,
            );
          }
          const round = this.getActiveRound();
          if (!round || round.round_status !== 'ACTIVE') {
            throw new GameRoomError('QUESTION_NOT_ACTIVE', 'No active round to close', 409);
          }
          this.sql.exec(
            "UPDATE active_round SET round_status = 'CLOSED', closed_at_ms = ? WHERE id = 1",
            nowMs,
          );
          if (state.game_type === 'TUG_OF_WAR') {
            this.sql.exec(
              `UPDATE participants
               SET unanswered_count = MAX(0, ? - (correct_count + wrong_count)),
                   finished_at_ms = COALESCE(finished_at_ms, ?)`,
              this.getQuestionCount(),
              nowMs,
            );
          } else if (state.mode === 'COMPETITION') {
            this.sql.exec(
              'UPDATE participants SET unanswered_count = MAX(0, ? - (correct_count + wrong_count))',
              round.question_index + 1,
            );
          }
          shouldScheduleAlarm = true;
          shouldFlushLeaderboard = true;
          shouldFlushLeaderboardForce = true;
          shouldFlushLeaderboardPlayers = true;
          const seq = this.appendEventInTx(
            'timer.sync',
            { questionId: round.question_id, roundStatus: 'CLOSED' },
            nowMs,
          );
          outgoingBroadcasts.push({
            protocolVersion: WS_PROTOCOL_VERSION,
            messageId: generateSafeId('msg', 6),
            matchId: state.match_id,
            type: 'timer.sync',
            eventSeq: seq,
            questionIndex: round.question_index,
            questionId: round.question_id,
            roundStatus: 'CLOSED',
            deadlineAtMs: round.deadline_at_ms,
            remainingMs: 0,
            serverNowMs: nowMs,
          });
          break;
        }

        case 'PAUSE_MATCH': {
          if (state.status !== 'IN_PROGRESS') {
            throw new GameRoomError(
              'INVALID_STATE_TRANSITION',
              `Cannot pause match from "${state.status}"`,
              409,
            );
          }
          const matchRemOnPause = this.computeMatchRemainingMs(state, nowMs);
          this.sql.exec(
            "UPDATE match_state SET status = 'PAUSED', paused_at_ms = ?, match_remaining_ms_on_pause = ?, match_deadline_at_ms = NULL WHERE id = 1",
            nowMs,
            matchRemOnPause,
          );
          const round = this.getActiveRound();
          if (round && round.round_status === 'ACTIVE' && round.deadline_at_ms !== null) {
            const rem = computeRemainingMs(nowMs, round.deadline_at_ms);
            this.sql.exec(
              'UPDATE active_round SET remaining_ms_on_pause = ?, deadline_at_ms = NULL WHERE id = 1',
              rem,
            );
          }
          shouldScheduleAlarm = true;
          shouldFlushLeaderboard = true;
          break;
        }

        case 'RESUME_MATCH': {
          if (state.status !== 'PAUSED') {
            throw new GameRoomError(
              'INVALID_STATE_TRANSITION',
              `Cannot resume match from "${state.status}"`,
              409,
            );
          }
          const hasWholeQuizTimer =
            state.mode === 'CUSTOM' && config.customConfig.wholeQuizTimerSec !== null;
          const resumeMatchRem = this.computeMatchRemainingMs(state, nowMs);
          if (hasWholeQuizTimer && resumeMatchRem !== null && resumeMatchRem <= 0) {
            completedAtMs = nowMs;
            this.completeMatchInTx(nowMs);
            shouldScheduleAlarm = true;
            shouldFlushLeaderboard = true;
            shouldFlushLeaderboardForce = true;
            shouldFlushLeaderboardPlayers = true;
            break;
          }
          const pausedDurationMs =
            state.paused_at_ms !== null ? Math.max(0, nowMs - state.paused_at_ms) : 0;
          const restoredMatchDeadline =
            resumeMatchRem !== null && resumeMatchRem > 0 ? nowMs + resumeMatchRem : null;
          this.sql.exec(
            "UPDATE match_state SET status = 'IN_PROGRESS', paused_at_ms = NULL, match_deadline_at_ms = ?, match_remaining_ms_on_pause = NULL WHERE id = 1",
            restoredMatchDeadline,
          );
          if (restoredMatchDeadline !== null) {
            shouldScheduleAlarm = true;
          }
          const round = this.getActiveRound();
          if (round && round.round_status === 'ACTIVE') {
            const rem = round.remaining_ms_on_pause ?? 0;
            if (rem <= 0) {
              // Remaining time was zero at pause; close round rather than gifting extra time.
              this.sql.exec(
                "UPDATE active_round SET round_status = 'CLOSED', closed_at_ms = ?, remaining_ms_on_pause = NULL WHERE id = 1",
                nowMs,
              );
              if (state.game_type === 'TUG_OF_WAR') {
                this.sql.exec(
                  `UPDATE participants
                   SET unanswered_count = MAX(0, ? - (correct_count + wrong_count)),
                       finished_at_ms = COALESCE(finished_at_ms, ?)`,
                  questionCount,
                  nowMs,
                );
              }
              shouldScheduleAlarm = true;
              const seq = this.appendEventInTx(
                'timer.sync',
                { questionId: round.question_id, roundStatus: 'CLOSED' },
                nowMs,
              );
              outgoingBroadcasts.push({
                protocolVersion: WS_PROTOCOL_VERSION,
                messageId: generateSafeId('msg', 6),
                matchId: state.match_id,
                type: 'timer.sync',
                eventSeq: seq,
                questionIndex: round.question_index,
                questionId: round.question_id,
                roundStatus: 'CLOSED',
                deadlineAtMs: null,
                remainingMs: 0,
                serverNowMs: nowMs,
              });
            } else {
              const newDeadline = nowMs + rem;
              this.sql.exec(
                'UPDATE active_round SET deadline_at_ms = ?, remaining_ms_on_pause = NULL WHERE id = 1',
                newDeadline,
              );
              if (state.game_type === 'TUG_OF_WAR' && pausedDurationMs > 0) {
                this.sql.exec(
                  `UPDATE participants
                   SET current_question_started_at_ms = current_question_started_at_ms + ?
                   WHERE current_question_started_at_ms IS NOT NULL AND finished_at_ms IS NULL`,
                  pausedDurationMs,
                );
              }
              shouldScheduleAlarm = true;
              const seq = this.appendEventInTx(
                'timer.sync',
                { questionId: round.question_id, deadlineAtMs: newDeadline },
                nowMs,
              );
              outgoingBroadcasts.push({
                protocolVersion: WS_PROTOCOL_VERSION,
                messageId: generateSafeId('msg', 6),
                matchId: state.match_id,
                type: 'timer.sync',
                eventSeq: seq,
                questionIndex: round.question_index,
                questionId: round.question_id,
                roundStatus: 'ACTIVE',
                deadlineAtMs: newDeadline,
                remainingMs: rem,
                serverNowMs: nowMs,
              });
            }
          }
          break;
        }

        case 'INTERRUPT_MATCH': {
          if (state.status !== 'IN_PROGRESS' && state.status !== 'PAUSED') {
            throw new GameRoomError(
              'INVALID_STATE_TRANSITION',
              `Cannot interrupt match from "${state.status}"`,
              409,
            );
          }
          const reason = cmd.reason?.trim() || 'HOST_INTERRUPTED';
          const matchRemOnInterrupt = this.computeMatchRemainingMs(state, nowMs);
          this.sql.exec(
            "UPDATE match_state SET status = 'INTERRUPTED', interrupted_reason = ?, paused_at_ms = COALESCE(paused_at_ms, ?), match_remaining_ms_on_pause = ?, match_deadline_at_ms = NULL WHERE id = 1",
            reason,
            nowMs,
            matchRemOnInterrupt,
          );
          const round = this.getActiveRound();
          if (round && round.round_status === 'ACTIVE' && round.deadline_at_ms !== null) {
            const rem = computeRemainingMs(nowMs, round.deadline_at_ms);
            this.sql.exec(
              'UPDATE active_round SET remaining_ms_on_pause = ?, deadline_at_ms = NULL WHERE id = 1',
              rem,
            );
          }
          shouldScheduleAlarm = true;
          break;
        }

        case 'RECOVER_MATCH': {
          if (state.status !== 'INTERRUPTED') {
            throw new GameRoomError(
              'INVALID_STATE_TRANSITION',
              `RECOVER_MATCH requires INTERRUPTED status, got "${state.status}"`,
              409,
            );
          }
          const action = cmd.recoveryAction ?? 'RESUME_ROUND';
          const round = this.getActiveRound();
          const hasWholeQuizTimer =
            state.mode === 'CUSTOM' && config.customConfig.wholeQuizTimerSec !== null;
          const recoverMatchRem = this.computeMatchRemainingMs(state, nowMs);

          if (
            action !== 'END_MATCH' &&
            hasWholeQuizTimer &&
            recoverMatchRem !== null &&
            recoverMatchRem <= 0
          ) {
            completedAtMs = nowMs;
            this.completeMatchInTx(nowMs);
            shouldScheduleAlarm = true;
            shouldFlushLeaderboard = true;
            shouldFlushLeaderboardForce = true;
            shouldFlushLeaderboardPlayers = true;
            break;
          }

          const restoredMatchDeadline =
            hasWholeQuizTimer && recoverMatchRem !== null && recoverMatchRem > 0
              ? nowMs + recoverMatchRem
              : null;

          if (action === 'RESUME_ROUND') {
            const interruptedDurationMs =
              state.paused_at_ms !== null ? Math.max(0, nowMs - state.paused_at_ms) : 0;
            this.sql.exec(
              "UPDATE match_state SET status = 'IN_PROGRESS', interrupted_reason = NULL, paused_at_ms = NULL, match_deadline_at_ms = ?, match_remaining_ms_on_pause = NULL WHERE id = 1",
              restoredMatchDeadline,
            );
            if (restoredMatchDeadline !== null) {
              shouldScheduleAlarm = true;
            }
            if (round && round.round_status === 'ACTIVE') {
              const remMs = cmd.timeLimitSecOverride
                ? cmd.timeLimitSecOverride * 1000
                : Math.max(5_000, round.remaining_ms_on_pause ?? 15_000);
              const newDeadline = nowMs + remMs;
              this.sql.exec(
                'UPDATE active_round SET deadline_at_ms = ?, remaining_ms_on_pause = NULL WHERE id = 1',
                newDeadline,
              );
              if (state.game_type === 'TUG_OF_WAR' && interruptedDurationMs > 0) {
                this.sql.exec(
                  `UPDATE participants
                   SET current_question_started_at_ms = current_question_started_at_ms + ?
                   WHERE current_question_started_at_ms IS NOT NULL AND finished_at_ms IS NULL`,
                  interruptedDurationMs,
                );
              }
              shouldScheduleAlarm = true;
              const seq = this.appendEventInTx(
                'timer.sync',
                { recovered: true, deadlineAtMs: newDeadline },
                nowMs,
              );
              outgoingBroadcasts.push({
                protocolVersion: WS_PROTOCOL_VERSION,
                messageId: generateSafeId('msg', 6),
                matchId: state.match_id,
                type: 'timer.sync',
                eventSeq: seq,
                questionIndex: round.question_index,
                questionId: round.question_id,
                roundStatus: 'ACTIVE',
                deadlineAtMs: newDeadline,
                remainingMs: remMs,
                serverNowMs: nowMs,
              });
            }
          } else if (action === 'CLOSE_ROUND_AND_CONTINUE') {
            this.sql.exec(
              "UPDATE match_state SET status = 'IN_PROGRESS', interrupted_reason = NULL, match_deadline_at_ms = ?, match_remaining_ms_on_pause = NULL WHERE id = 1",
              restoredMatchDeadline,
            );
            if (restoredMatchDeadline !== null) {
              shouldScheduleAlarm = true;
            }
            if (round && round.round_status === 'ACTIVE') {
              this.sql.exec(
                "UPDATE active_round SET round_status = 'CLOSED', closed_at_ms = ?, remaining_ms_on_pause = NULL WHERE id = 1",
                nowMs,
              );
            }
          } else {
            completedAtMs = nowMs;
            this.completeMatchInTx(nowMs);
            shouldScheduleAlarm = true;
            shouldFlushLeaderboard = true;
            shouldFlushLeaderboardForce = true;
            shouldFlushLeaderboardPlayers = true;
          }
          break;
        }

        case 'END_MATCH': {
          if (
            state.status !== 'IN_PROGRESS' &&
            state.status !== 'PAUSED' &&
            state.status !== 'INTERRUPTED' &&
            state.status !== 'LOBBY'
          ) {
            throw new GameRoomError(
              'INVALID_STATE_TRANSITION',
              `Cannot end match from "${state.status}"`,
              409,
            );
          }
          completedAtMs = nowMs;
          this.completeMatchInTx(nowMs);
          shouldScheduleAlarm = true;
          shouldFlushLeaderboard = true;
          shouldFlushLeaderboardForce = true;
          shouldFlushLeaderboardPlayers = true;
          break;
        }

        case 'CANCEL_MATCH': {
          if (state.status === 'COMPLETED' || state.status === 'CANCELLED') {
            throw new GameRoomError(
              'INVALID_STATE_TRANSITION',
              `Cannot cancel match in terminal status "${state.status}"`,
              409,
            );
          }
          completedAtMs = nowMs;
          this.sql.exec(
            "UPDATE match_state SET status = 'CANCELLED', completed_at_ms = ?, coordinator_sync_pending = 1 WHERE id = 1",
            nowMs,
          );
          const round = this.getActiveRound();
          if (round && round.round_status === 'ACTIVE') {
            this.sql.exec(
              "UPDATE active_round SET round_status = 'CLOSED', closed_at_ms = ? WHERE id = 1",
              nowMs,
            );
          }
          shouldScheduleAlarm = true;
          break;
        }

        case 'PUBLISH_RESULTS': {
          if (state.status !== 'COMPLETED') {
            throw new GameRoomError(
              'INVALID_STATE_TRANSITION',
              `PUBLISH_RESULTS requires COMPLETED status, got "${state.status}"`,
              409,
            );
          }
          const nextPubVer = state.published_version + 1;
          const nextPolicy = cmd.resultRevealPolicy ?? state.result_reveal_policy;
          this.sql.exec(
            `UPDATE match_state
             SET results_published = 1, results_published_at_ms = ?, published_version = ?,
                 result_reveal_policy = ?, leaderboard_dirty = 1
             WHERE id = 1`,
            nowMs,
            nextPubVer,
            nextPolicy,
          );

          const outboxRows = this.sql
            .exec<OutboxRow>('SELECT * FROM archive_outbox WHERE id = 1')
            .toArray();
          if (outboxRows.length > 0) {
            const ob = outboxRows[0];
            if (ob.status === 'PENDING' || ob.status === 'RETRY_PENDING') {
              const payload = JSON.parse(ob.archive_payload_json) as ArchiveMatchInput;
              const updatedPayload: ArchiveMatchInput = {
                ...payload,
                summary: {
                  ...payload.summary,
                  resultsPublished: true,
                  resultsPublishedAt: new Date(nowMs).toISOString(),
                  publishedVersion: nextPubVer,
                  resultRevealPolicy: nextPolicy,
                },
              };
              this.sql.exec(
                'UPDATE archive_outbox SET archive_payload_json = ?, updated_at_ms = ? WHERE id = 1',
                JSON.stringify(updatedPayload),
                nowMs,
              );
            } else if (ob.status === 'COMPLETED') {
              // Archive already landed in DynamoDB -> schedule/run AP9 publishResults sync.
              this.sql.exec(
                `UPDATE archive_outbox
                 SET publish_sync_status = 'PENDING', publish_sync_attempts = 0,
                     publish_next_retry_at_ms = ?, updated_at_ms = ?
                 WHERE id = 1`,
                nowMs + 500,
                nowMs,
              );
              shouldScheduleAlarm = true;
              shouldFlushOutboxImmediately = true;
            }
          }
          shouldFlushLeaderboard = true;
          shouldFlushLeaderboardForce = true;
          shouldFlushLeaderboardPlayers = true;
          break;
        }
      }

      if (nextQuestionIndex !== state.current_question_index) {
        this.sql.exec(
          'UPDATE match_state SET current_question_index = ? WHERE id = 1',
          nextQuestionIndex,
        );
      }

      const updatedState = this.getMatchStateOrThrow();
      const eventSeq = this.appendEventInTx(
        `host.${cmd.command.toLowerCase()}`,
        { status: updatedState.status, currentQuestionIndex: updatedState.current_question_index },
        nowMs,
      );
      this.saveRecoverySnapshotInTx(eventSeq, updatedState.status, nowMs);

      outgoingBroadcasts.push({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: updatedState.match_id,
        type: 'match.state',
        eventSeq,
        status: updatedState.status,
        currentQuestionIndex: updatedState.current_question_index,
        interruptedReason: updatedState.interrupted_reason,
        resultsPublished: updatedState.results_published === 1,
        serverNowMs: nowMs,
      });

      const responseObj = {
        matchId: updatedState.match_id,
        status: updatedState.status,
        eventSeq,
        currentQuestionIndex: updatedState.current_question_index,
        completedAtMs,
        serverNowMs: nowMs,
        ...(uniqueAllocationApplied ? { uniqueAllocationApplied: true } : {}),
      };

      this.sql.exec(
        `INSERT INTO idempotency_records (scope, principal_id, idempotency_key, payload_hash, result_json, created_at_ms)
         VALUES ('HOST_COMMAND', ?, ?, ?, ?, ?)`,
        params.adminId,
        cmd.commandId,
        cmdPayloadHash,
        JSON.stringify(responseObj),
        nowMs,
      );

      return {
        ...responseObj,
        idempotentReplay: false,
        flushLeaderboardForce: shouldFlushLeaderboardForce,
        flushLeaderboardPlayers: shouldFlushLeaderboardPlayers,
        latestStateForBroadcast: updatedState as MatchStateRow | null,
      };
    });

    if (shouldScheduleAlarm) {
      await this.rescheduleNextAlarm(nowMs);
    }

    // Deliver player-scoped messages (e.g., Tug initial question.delivered) before match.state
    // so client WebSockets receive strictly non-decreasing eventSeq numbers.
    for (const dm of directMessages) {
      this.sendToPrincipal(dm.role, dm.principalId, dm.message);
    }

    if (result.latestStateForBroadcast) {
      for (const msg of outgoingBroadcasts) {
        this.broadcastServerMessageWithPrivacy(msg, result.latestStateForBroadcast);
      }
    } else {
      for (const msg of outgoingBroadcasts) {
        this.broadcastMessage(msg);
      }
    }

    if (shouldFlushLeaderboard) {
      this.flushCoalescedLeaderboard(nowMs, {
        force: result.flushLeaderboardForce ?? false,
        includePlayers: result.flushLeaderboardPlayers ?? false,
      });
    }

    const publicResult = {
      matchId: result.matchId,
      status: result.status,
      eventSeq: result.eventSeq,
      currentQuestionIndex: result.currentQuestionIndex,
      completedAtMs: result.completedAtMs,
      serverNowMs: result.serverNowMs,
      idempotentReplay: result.idempotentReplay,
      ...('uniqueAllocationApplied' in result && result.uniqueAllocationApplied
        ? { uniqueAllocationApplied: true }
        : {}),
    };

    if (shouldFlushOutboxImmediately) {
      this.ctx.waitUntil(this.flushArchiveOutbox().then(() => undefined));
    }

    if (!publicResult.idempotentReplay) {
      const synced = await this.syncCoordinatorBestEffort({
        matchId: publicResult.matchId,
        status: publicResult.status,
        updatedAtMs: publicResult.serverNowMs,
        endedAtMs:
          publicResult.status === 'COMPLETED' || publicResult.status === 'CANCELLED'
            ? publicResult.completedAtMs ?? publicResult.serverNowMs
            : null,
      });
      if (!synced) {
        await this.rescheduleNextAlarm(nowMs);
      }
    }

    return publicResult;
  }

  private completeMatchInTx(nowMs: number): void {
    const beforeState = this.getMatchStateOrThrow();
    const autoPublishOnEnd =
      beforeState.result_reveal_policy === 'AFTER_MATCH_END' && beforeState.results_published === 0;
    this.sql.exec(
      `UPDATE match_state
       SET status = 'COMPLETED',
           completed_at_ms = ?,
           interrupted_reason = NULL,
           coordinator_sync_pending = 1,
           match_deadline_at_ms = NULL,
           match_remaining_ms_on_pause = NULL,
           results_published = CASE WHEN ? = 1 THEN 1 ELSE results_published END,
           results_published_at_ms = CASE WHEN ? = 1 THEN COALESCE(results_published_at_ms, ?) ELSE results_published_at_ms END,
           published_version = CASE WHEN ? = 1 AND published_version = 0 THEN 1 ELSE published_version END
       WHERE id = 1`,
      nowMs,
      autoPublishOnEnd ? 1 : 0,
      autoPublishOnEnd ? 1 : 0,
      nowMs,
      autoPublishOnEnd ? 1 : 0,
    );
    const round = this.getActiveRound();
    if (round && round.round_status === 'ACTIVE') {
      this.sql.exec(
        "UPDATE active_round SET round_status = 'CLOSED', closed_at_ms = ? WHERE id = 1",
        nowMs,
      );
    }

    // Compute accurate unanswered_count for every participant from the immutable match question count.
    const questionCount = this.getQuestionCount();
    this.sql.exec(
      `UPDATE participants
       SET unanswered_count = MAX(0, ? - (correct_count + wrong_count)),
           finished_at_ms = COALESCE(finished_at_ms, ?)`,
      questionCount,
      nowMs,
    );

    const refreshed = this.getMatchStateOrThrow();
    const archivePayload = this.buildArchivePayloadInTx(refreshed, new Date(nowMs).toISOString());

    this.sql.exec(
      `INSERT INTO archive_outbox (
        id, match_id, status, attempts, archive_payload_json,
        next_retry_at_ms, created_at_ms, updated_at_ms, publish_sync_status, publish_sync_attempts
      ) VALUES (1, ?, 'PENDING', 0, ?, ?, ?, ?, 'NONE', 0)
      ON CONFLICT(id) DO NOTHING`,
      refreshed.match_id,
      JSON.stringify(archivePayload),
      nowMs + 500,
      nowMs,
      nowMs,
    );
  }

  /**
   * Authoritative, transactional, idempotent answer submission primitive.
   * Persists accepted answer in SQLite before returning acceptance and coalesces leaderboard updates.
   */
  public async submitAnswer(params: {
    readonly participantId: string;
    readonly questionId: string;
    readonly selectedOptionId: string;
    readonly idempotencyKey: string;
  }): Promise<
    | {
        readonly accepted: true;
        readonly duplicate: boolean;
        readonly eventSeq: number;
        readonly acceptedAtMs: number;
        readonly answerDurationMs: number;
        readonly isCorrect?: boolean;
        readonly scoreDeltaMilli?: number;
        readonly nextQuestion?: PublicQuestionView | null;
        readonly participantCompleted?: boolean;
      }
    | {
        readonly accepted: false;
        readonly eventSeq: number;
        readonly reasonCode: string;
        readonly message: string;
      }
  > {
    const nowMs = Date.now();
    let coalesceMs = DEFAULT_LEADERBOARD_COALESCE_MS;
    let shouldScheduleCoalesce = false;

    const outcome = this.ctx.storage.transactionSync(() => {
      const state = this.getMatchStateOrThrow();
      const config = this.getMatchConfig(state);
      coalesceMs = config.leaderboardCoalesceMs;
      const revealAnswers = this.canRevealAnswersToPlayer(state);

      // 1. Exact idempotency check
      const idemRows = this.sql
        .exec<{ result_json: string }>(
          `SELECT result_json FROM idempotency_records
           WHERE scope = 'ANSWER' AND principal_id = ? AND idempotency_key = ?`,
          params.participantId,
          params.idempotencyKey,
        )
        .toArray();

      if (idemRows.length > 0) {
        const cached = JSON.parse(idemRows[0].result_json) as {
          acceptedAtMs: number;
          answerDurationMs: number;
          isCorrect: boolean;
          scoreDeltaMilli: number;
          eventSeq: number;
          nextQuestion?: PublicQuestionView | null;
          participantCompleted?: boolean;
        };
        return {
          accepted: true as const,
          duplicate: true,
          eventSeq: cached.eventSeq,
          acceptedAtMs: cached.acceptedAtMs,
          answerDurationMs: cached.answerDurationMs,
          ...(revealAnswers
            ? { isCorrect: cached.isCorrect, scoreDeltaMilli: cached.scoreDeltaMilli }
            : {}),
          ...(cached.nextQuestion !== undefined ? { nextQuestion: cached.nextQuestion } : {}),
          ...(cached.participantCompleted !== undefined
            ? { participantCompleted: cached.participantCompleted }
            : {}),
        };
      }

      if (state.status !== 'IN_PROGRESS') {
        return {
          accepted: false as const,
          eventSeq: state.event_seq,
          reasonCode: 'QUESTION_NOT_ACTIVE',
          message: `Match is in status "${state.status}"`,
        };
      }

      const round = this.getActiveRound();
      if (
        !round ||
        round.round_status !== 'ACTIVE' ||
        (state.game_type !== 'TUG_OF_WAR' && round.question_id !== params.questionId)
      ) {
        return {
          accepted: false as const,
          eventSeq: state.event_seq,
          reasonCode: 'QUESTION_NOT_ACTIVE',
          message: 'Submitted question is not currently active',
        };
      }

      let tugParticipant: ParticipantRow | null = null;
      let tugQuestionOrder: string[] = [];
      if (state.game_type === 'TUG_OF_WAR') {
        const pRows = this.sql
          .exec<ParticipantRow>('SELECT * FROM participants WHERE participant_id = ?', params.participantId)
          .toArray();
        if (pRows.length === 0) {
          return {
            accepted: false as const,
            eventSeq: state.event_seq,
            reasonCode: 'PARTICIPANT_NOT_FOUND',
            message: 'Participant record not found for Tug of War answer',
          };
        }
        tugParticipant = pRows[0];
        tugQuestionOrder = tugParticipant.question_order_json
          ? (JSON.parse(tugParticipant.question_order_json) as string[])
          : [];
        const expectedCheck = assertParticipantExpectedQuestion({
          questionOrder: tugQuestionOrder,
          currentStepIndex: tugParticipant.current_step_index,
          submittedQuestionId: params.questionId,
        });
        if (!expectedCheck.ok) {
          return {
            accepted: false as const,
            eventSeq: state.event_seq,
            reasonCode: 'QUESTION_NOT_ACTIVE',
            message: expectedCheck.reason,
          };
        }
      }

      if (
        state.mode === 'CUSTOM' &&
        state.match_deadline_at_ms !== null &&
        isDeadlinePassed(nowMs, state.match_deadline_at_ms, config.defaultRoundGraceMs)
      ) {
        return {
          accepted: false as const,
          eventSeq: state.event_seq,
          reasonCode: 'ANSWER_DEADLINE_PASSED',
          message: 'Whole-quiz server deadline has passed',
        };
      }

      if (
        round.deadline_at_ms === null ||
        isDeadlinePassed(nowMs, round.deadline_at_ms, config.defaultRoundGraceMs)
      ) {
        return {
          accepted: false as const,
          eventSeq: state.event_seq,
          reasonCode: 'ANSWER_DEADLINE_PASSED',
          message: 'Server deadline for active question has passed',
        };
      }

      const qRows = this.sql
        .exec<QuestionRow>('SELECT * FROM match_questions WHERE question_id = ?', params.questionId)
        .toArray();
      if (qRows.length === 0) {
        return {
          accepted: false as const,
          eventSeq: state.event_seq,
          reasonCode: 'QUESTION_NOT_ACTIVE',
          message: 'Question not found in match snapshot',
        };
      }
      const question = qRows[0];
      const questionType: QuestionType = question.question_type ?? 'MULTIPLE_CHOICE';
      let normalizedSubmittedSelection = params.selectedOptionId;
      let isCorrectRaw = false;

      if (questionType === 'EXACT_MATCH') {
        const trimmed = params.selectedOptionId.trim();
        if (trimmed.length === 0 || trimmed.length > 256) {
          return {
            accepted: false as const,
            eventSeq: state.event_seq,
            reasonCode: 'INVALID_OPTION',
            message: 'Exact-match answer must be between 1 and 256 characters',
          };
        }
        normalizedSubmittedSelection = trimmed;
        const acceptedList = question.accepted_answers_json
          ? (JSON.parse(question.accepted_answers_json) as string[])
          : [question.correct_option_id];
        isCorrectRaw = evaluateExactMatchAnswer({
          submittedText: trimmed,
          acceptedAnswers: acceptedList,
        });
      } else {
        const options = JSON.parse(question.options_json) as Array<{ optionId: string }>;
        if (!options.some((o) => o.optionId === params.selectedOptionId)) {
          return {
            accepted: false as const,
            eventSeq: state.event_seq,
            reasonCode: 'INVALID_OPTION',
            message: 'Selected option is not valid for this question',
          };
        }
        isCorrectRaw = params.selectedOptionId === question.correct_option_id;
      }

      // 2. Duplicate answer or isolated Custom Mode answer change check
      const existingAns = this.sql
        .exec<AcceptedAnswerRow>(
          'SELECT * FROM accepted_answers WHERE participant_id = ? AND question_id = ?',
          params.participantId,
          params.questionId,
        )
        .toArray();
      const canChangeAnswer =
        state.mode === 'CUSTOM' && config.customConfig.allowAnswerChange && existingAns.length > 0;
      if (existingAns.length > 0 && !canChangeAnswer) {
        return {
          accepted: false as const,
          eventSeq: state.event_seq,
          reasonCode: 'ANSWER_ALREADY_ACCEPTED',
          message: 'An answer for this question was already accepted',
        };
      }

      // 3. Server-authoritative scoring: Competition Mode vs isolated Custom Mode vs Tug of War
      const scored =
        state.game_type === 'TUG_OF_WAR' && tugParticipant
          ? scoreTugOfWarAnswer({
              isCorrect: isCorrectRaw,
              basePoints: question.base_points,
              questionStartedAtMs:
                tugParticipant.current_question_started_at_ms ?? round.started_at_ms ?? nowMs,
              acceptedAtMs: nowMs,
              timeLimitSec: question.time_limit_sec,
              deadlineAtMs: round.deadline_at_ms,
              scoringProfile:
                state.mode === 'CUSTOM' ? config.customConfig.scoringProfile : 'ACCURACY_ONLY',
              negativeMarkingMilli:
                state.mode === 'CUSTOM' ? config.customConfig.negativeMarkingMilli : 0,
            })
          : state.mode === 'COMPETITION' && state.game_type === 'LIVE_QUIZ'
            ? scoreOfficialLiveQuizAnswer({
                isCorrect: isCorrectRaw,
                serverNowMs: nowMs,
                deadlineAtMs: round.deadline_at_ms,
                timeLimitSec: question.time_limit_sec,
              })
            : state.mode === 'CUSTOM' && state.game_type === 'LIVE_QUIZ'
              ? scoreCustomLiveQuizAnswer({
                  isCorrect: isCorrectRaw,
                  serverNowMs: nowMs,
                  deadlineAtMs: round.deadline_at_ms,
                  timeLimitSec: question.time_limit_sec,
                  basePoints: question.base_points,
                  custom: config.customConfig,
                })
              : {
                  isCorrect: isCorrectRaw,
                  scoreDeltaMilli: isCorrectRaw ? question.base_points * 1000 : 0,
                  answerDurationMs: Math.max(
                    0,
                    Math.round(question.time_limit_sec * 1000) -
                      computeRemainingMs(nowMs, round.deadline_at_ms),
                  ),
                  remainingWholeSeconds: Math.floor(
                    computeRemainingMs(nowMs, round.deadline_at_ms) / 1000,
                  ),
                };
      const isCorrect = scored.isCorrect;
      const scoreDeltaMilli = scored.scoreDeltaMilli;
      const durationMs = scored.answerDurationMs;
      let nextQuestion: PublicQuestionView | null | undefined;
      let participantCompleted: boolean | undefined;

      if (canChangeAnswer) {
        const prev = existingAns[0];
        const prevCorrect = prev.is_correct === 1 ? 1 : 0;
        const prevWrong = prev.is_correct === 0 ? 1 : 0;
        this.sql.exec(
          `UPDATE accepted_answers
           SET selected_option_id = ?, is_correct = ?, score_delta_milli = ?,
               answer_duration_ms = ?, accepted_at_ms = ?, idempotency_key = ?
           WHERE answer_id = ?`,
          normalizedSubmittedSelection,
          isCorrect ? 1 : 0,
          scoreDeltaMilli,
          durationMs,
          nowMs,
          params.idempotencyKey,
          prev.answer_id,
        );
        this.sql.exec(
          `UPDATE participants
           SET score_milli = score_milli + ?,
               total_answer_time_ms = total_answer_time_ms + ?,
               correct_count = correct_count + ?,
               wrong_count = wrong_count + ?
           WHERE participant_id = ?`,
          scoreDeltaMilli - prev.score_delta_milli,
          durationMs - prev.answer_duration_ms,
          (isCorrect ? 1 : 0) - prevCorrect,
          (isCorrect ? 0 : 1) - prevWrong,
          params.participantId,
        );
      } else {
        const answerId = generateSafeId('ans', 8);
        this.sql.exec(
          `INSERT INTO accepted_answers (
            answer_id, participant_id, question_id, question_index,
            selected_option_id, is_correct, score_delta_milli,
            answer_duration_ms, accepted_at_ms, idempotency_key
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          answerId,
          params.participantId,
          params.questionId,
          question.question_index,
          normalizedSubmittedSelection,
          isCorrect ? 1 : 0,
          scoreDeltaMilli,
          durationMs,
          nowMs,
          params.idempotencyKey,
        );

        if (state.game_type === 'TUG_OF_WAR' && tugParticipant) {
          const nextStepIndex = tugParticipant.current_step_index + 1;
          const isFinished = nextStepIndex >= tugQuestionOrder.length;
          const nextQRow =
            !isFinished && tugQuestionOrder[nextStepIndex]
              ? this.getQuestionById(tugQuestionOrder[nextStepIndex])
              : null;
          nextQuestion = nextQRow ? toPublicQuestion(nextQRow) : null;
          participantCompleted = isFinished;
          this.sql.exec(
            `UPDATE participants
             SET score_milli = score_milli + ?,
                 total_answer_time_ms = total_answer_time_ms + ?,
                 correct_count = correct_count + ?,
                 wrong_count = wrong_count + ?,
                 current_step_index = ?,
                 current_question_started_at_ms = ?,
                 finished_at_ms = ?
             WHERE participant_id = ?`,
            scoreDeltaMilli,
            durationMs,
            isCorrect ? 1 : 0,
            isCorrect ? 0 : 1,
            nextStepIndex,
            isFinished ? null : nowMs,
            isFinished ? nowMs : null,
            params.participantId,
          );
        } else {
          this.sql.exec(
            `UPDATE participants
             SET score_milli = score_milli + ?,
                 total_answer_time_ms = total_answer_time_ms + ?,
                 correct_count = correct_count + ?,
                 wrong_count = wrong_count + ?
             WHERE participant_id = ?`,
            scoreDeltaMilli,
            durationMs,
            isCorrect ? 1 : 0,
            isCorrect ? 0 : 1,
            params.participantId,
          );
        }
      }

      this.sql.exec('UPDATE match_state SET leaderboard_dirty = 1 WHERE id = 1');

      const eventSeq = this.appendEventInTx(
        'answer.accepted',
        {
          participantId: params.participantId,
          questionId: params.questionId,
          acceptedAtMs: nowMs,
        },
        nowMs,
      );

      const storedResult = {
        acceptedAtMs: nowMs,
        answerDurationMs: durationMs,
        isCorrect,
        scoreDeltaMilli,
        eventSeq,
        ...(nextQuestion !== undefined ? { nextQuestion } : {}),
        ...(participantCompleted !== undefined ? { participantCompleted } : {}),
      };

      this.sql.exec(
        `INSERT INTO idempotency_records (scope, principal_id, idempotency_key, result_json, created_at_ms)
         VALUES ('ANSWER', ?, ?, ?, ?)`,
        params.participantId,
        params.idempotencyKey,
        JSON.stringify(storedResult),
        nowMs,
      );

      shouldScheduleCoalesce = true;

      return {
        accepted: true as const,
        duplicate: false,
        eventSeq,
        acceptedAtMs: nowMs,
        answerDurationMs: durationMs,
        ...(revealAnswers ? { isCorrect, scoreDeltaMilli } : {}),
        ...(nextQuestion !== undefined ? { nextQuestion } : {}),
        ...(participantCompleted !== undefined ? { participantCompleted } : {}),
      };
    });

    if (shouldScheduleCoalesce) {
      this.scheduleLeaderboardCoalesce(nowMs, coalesceMs);
    }

    return outcome;
  }

  /**
   * Returns current authoritative engine snapshot for coordinator/admin status queries.
   */
  public async getEngineSnapshot(): Promise<EngineSnapshotView> {
    const state = this.getMatchStateOrThrow();
    const config = this.getMatchConfig(state);
    const round = this.getActiveRound();
    return {
      matchId: state.match_id,
      title: state.title,
      gameType: state.game_type,
      mode: state.mode,
      status: state.status,
      resultRevealPolicy: state.result_reveal_policy,
      resultsPublished: state.results_published === 1,
      publishedVersion: state.published_version,
      eventSeq: state.event_seq,
      currentQuestionIndex: state.current_question_index,
      questionCount: this.getQuestionCount(),
      jumbleQuestions: Boolean(config.jumbleQuestions),
      timerMode:
        state.mode === 'CUSTOM' && config.customConfig.wholeQuizTimerSec
          ? 'WHOLE_QUIZ'
          : 'PER_QUESTION',
      scoringProfile: config.customConfig.scoringProfile,
      maxParticipants: config.maxParticipants,
      ...(state.game_type === 'TUG_OF_WAR'
        ? {
            questionDistributionMode: config.questionDistributionMode,
            ...(config.uniqueAllocationSummary
              ? { uniqueAllocationSummary: config.uniqueAllocationSummary }
              : {}),
          }
        : {}),
      rosterVerificationRequired: Boolean(config.requireRosterVerification),
      usePermanentStudentRegistry: Boolean(config.usePermanentStudentRegistry),
      interruptedReason: state.interrupted_reason,
      matchDeadlineAtMs: state.match_deadline_at_ms,
      matchRemainingMsOnPause: state.match_remaining_ms_on_pause,
      allowAnswerChange:
        state.mode === 'CUSTOM' &&
        state.game_type === 'LIVE_QUIZ' &&
        config.customConfig.allowAnswerChange,
      ...(state.game_type === 'TUG_OF_WAR' ? { tugState: this.buildTugLiveState(state) } : {}),
      activeRound: round
        ? {
            questionIndex: round.question_index,
            questionId: round.question_id,
            roundStatus: round.round_status,
            startedAtMs: round.started_at_ms,
            deadlineAtMs: round.deadline_at_ms,
            remainingMsOnPause: round.remaining_ms_on_pause,
            roundVersion: round.round_version,
          }
        : null,
      serverNowMs: Date.now(),
    };
  }

  public async getArchiveOutboxStatus(): Promise<OutboxRow | null> {
    const rows = this.sql.exec<OutboxRow>('SELECT * FROM archive_outbox WHERE id = 1').toArray();
    return rows.length > 0 ? rows[0] : null;
  }

  /**
   * Admin-only full participant management view (includes private Student ID, Roll Number,
   * Branch, Section, connection/revocation status, and recent rejected join attempts).
   */
  public async getAdminParticipants(): Promise<{
    readonly participants: AdminParticipantView[];
    readonly rejectedAttempts: RejectedJoinAttemptView[];
    readonly summary: {
      readonly total: number;
      readonly connected: number;
      readonly disconnected: number;
      readonly revoked: number;
      readonly teamA: number;
      readonly teamB: number;
    };
  }> {
    this.getMatchStateOrThrow();
    const connectedSet = this.reconcileAndGetConnectedPlayers();
    const participantRows = this.sql
      .exec<ParticipantRow>('SELECT * FROM participants ORDER BY joined_at_ms ASC')
      .toArray();
    const revokedRows = this.sql
      .exec<{ principal_id: string; active_cnt: number; total_cnt: number }>(
        `SELECT principal_id,
                SUM(CASE WHEN revoked_at_ms IS NULL THEN 1 ELSE 0 END) AS active_cnt,
                COUNT(*) AS total_cnt
         FROM sessions
         WHERE role = 'PLAYER'
         GROUP BY principal_id`,
      )
      .toArray();
    const revokedSet = new Set(
      revokedRows.filter((r) => r.total_cnt > 0 && r.active_cnt === 0).map((r) => r.principal_id),
    );

    const participants: AdminParticipantView[] = participantRows.map((p) => {
      const connected = connectedSet.has(p.participant_id);
      return {
        ...toPublicParticipant(p, connected, true),
        studentId: p.student_id,
        rollNumber: p.roll_number ?? null,
        branch: p.branch ?? null,
        section: p.section ?? null,
        ready: p.ready === 1,
        visibilityChangeCount: p.visibility_change_count,
        joinedAtMs: p.joined_at_ms,
        disconnectedAtMs: p.disconnected_at_ms ?? null,
        revoked: Boolean(p.removed_at_ms) || revokedSet.has(p.participant_id),
        removed: Boolean(p.removed_at_ms),
      };
    });

    const rejectedAttempts: RejectedJoinAttemptView[] = this.sql
      .exec<JoinAttemptRow>('SELECT * FROM join_attempts ORDER BY attempt_id DESC LIMIT 50')
      .toArray()
      .map((a) => ({
        attemptId: a.attempt_id,
        studentId: a.student_id,
        displayName: a.display_name,
        teamId: a.team_id,
        reasonCode: a.reason_code,
        message: a.message,
        attemptedAtMs: a.attempted_at_ms,
      }));

    return {
      participants,
      rejectedAttempts,
      summary: {
        total: participants.length,
        connected: participants.filter((p) => p.connected && !p.removed).length,
        disconnected: participants.filter((p) => !p.connected && !p.revoked).length,
        revoked: participants.filter((p) => p.revoked).length,
        teamA: participants.filter((p) => p.teamId === 'A' && !p.removed).length,
        teamB: participants.filter((p) => p.teamId === 'B' && !p.removed).length,
      },
    };
  }

  /**
   * Safely purges all GameRoom SQLite data, alarms, and sockets when deleting a non-active match.
   */
  public async deleteMatchData(): Promise<{ readonly cleaned: true }> {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1000, 'Match deleted by administrator');
      } catch {
        // Ignore closing errors.
      }
    }
    try {
      await this.ctx.storage.deleteAlarm();
    } catch {
      // Ignore if no alarm exists.
    }
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM accepted_answers');
      this.sql.exec('DELETE FROM sessions');
      this.sql.exec('DELETE FROM participants');
      this.sql.exec('DELETE FROM match_roster');
      this.sql.exec('DELETE FROM join_attempts');
      this.sql.exec('DELETE FROM active_round');
      this.sql.exec('DELETE FROM idempotency_records');
      this.sql.exec('DELETE FROM match_events');
      this.sql.exec('DELETE FROM recovery_snapshots');
      this.sql.exec('DELETE FROM archive_outbox');
      this.sql.exec('DELETE FROM match_questions');
      this.sql.exec('DELETE FROM match_state');
    });
    return { cleaned: true };
  }

  /**
   * Admin-only aggregate roster verification summary (never exposed on public routes).
   */
  public async getAdminRosterStatus(): Promise<{
    readonly required: boolean;
    readonly totalAuthorized: number;
    readonly verifiedCount: number;
    readonly branches: ReadonlyArray<{ readonly branch: string; readonly count: number; readonly verified: number }>;
  }> {
    const state = this.getMatchStateOrThrow();
    const config = this.getMatchConfig(state);
    const rows = this.sql
      .exec<{
        branch: string | null;
        verified_participant_id: string | null;
      }>('SELECT branch, verified_participant_id FROM match_roster')
      .toArray();
    const branchMap = new Map<string, { count: number; verified: number }>();
    let verifiedCount = 0;
    for (const r of rows) {
      const b = r.branch?.trim() || 'Unspecified';
      const cur = branchMap.get(b) ?? { count: 0, verified: 0 };
      cur.count += 1;
      if (r.verified_participant_id) {
        cur.verified += 1;
        verifiedCount += 1;
      }
      branchMap.set(b, cur);
    }
    return {
      required: Boolean(config.requireRosterVerification),
      totalAuthorized: rows.length,
      verifiedCount,
      branches: [...branchMap.entries()].map(([branch, stats]) => ({
        branch,
        count: stats.count,
        verified: stats.verified,
      })),
    };
  }

  /**
   * Admin-only authoritative results snapshot from GameRoom SQLite, available during
   * and after match completion regardless of whether live host WebSockets are open.
   */
  public async getAdminMatchResults(): Promise<{
    readonly engine: EngineSnapshotView;
    readonly leaderboard: LeaderboardEntryView[];
    readonly outbox: OutboxRow | null;
    readonly questions: Array<{
      readonly questionIndex: number;
      readonly questionId: string;
      readonly questionType: QuestionType;
      readonly topic: string | null;
      readonly prompt: string;
      readonly timeLimitSec: number;
      readonly basePoints: number;
      readonly answeredCount: number;
      readonly correctCount: number;
      readonly wrongCount: number;
      readonly avgDurationMs: number;
    }>;
  }> {
    const engine = await this.getEngineSnapshot();
    const leaderboard = this.buildLeaderboard(true);
    const outbox = await this.getArchiveOutboxStatus();
    const aggRows = this.sql
      .exec<{
        question_id: string;
        answered_cnt: number;
        correct_cnt: number;
        wrong_cnt: number;
        avg_dur: number | null;
      }>(
        `SELECT question_id,
                COUNT(*) AS answered_cnt,
                SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS correct_cnt,
                SUM(CASE WHEN is_correct = 0 THEN 1 ELSE 0 END) AS wrong_cnt,
                AVG(answer_duration_ms) AS avg_dur
         FROM accepted_answers
         GROUP BY question_id`,
      )
      .toArray();
    const aggByQ = new Map(aggRows.map((r) => [r.question_id, r]));
    const questions = this.sql
      .exec<QuestionRow>('SELECT * FROM match_questions ORDER BY question_index ASC')
      .toArray()
      .map((q) => {
        const agg = aggByQ.get(q.question_id);
        return {
          questionIndex: q.question_index,
          questionId: q.question_id,
          questionType: q.question_type ?? 'MULTIPLE_CHOICE',
          topic: q.topic ?? null,
          prompt: q.prompt,
          timeLimitSec: q.time_limit_sec,
          basePoints: q.base_points,
          answeredCount: Number(agg?.answered_cnt ?? 0),
          correctCount: Number(agg?.correct_cnt ?? 0),
          wrongCount: Number(agg?.wrong_cnt ?? 0),
          avgDurationMs: Math.round(Number(agg?.avg_dur ?? 0)),
        };
      });
    return { engine, leaderboard, outbox, questions };
  }

  /**
   * Participant-authenticated personal score, rank, and question-by-question review,
   * strictly enforcing resultRevealPolicy (including SCORE_ONLY and WINNERS_ONLY).
   */
  public async getParticipantResults(rawBody: unknown): Promise<{
    readonly matchId: string;
    readonly title: string;
    readonly gameType: 'LIVE_QUIZ' | 'TUG_OF_WAR';
    readonly mode: 'COMPETITION' | 'CUSTOM';
    readonly status: MatchStatus;
    readonly resultRevealPolicy: MatchStateRow['result_reveal_policy'];
    readonly resultsPublished: boolean;
    readonly revealed: boolean;
    readonly answersRevealed: boolean;
    readonly myResult: (PublicParticipantView & {
      readonly rank: number | null;
      readonly totalParticipants: number;
    }) | null;
    readonly winners: LeaderboardEntryView[];
    readonly tugState?: TugLiveStateView;
    readonly review: Array<{
      readonly questionIndex: number;
      readonly questionId: string;
      readonly questionType: QuestionType;
      readonly prompt: string;
      readonly options: Array<{ optionId: string; label: string }>;
      readonly selectedOptionId: string | null;
      readonly answerDurationMs: number | null;
      readonly isCorrect?: boolean;
      readonly scoreDeltaMilli?: number;
      readonly correctOptionId?: string;
      readonly acceptedAnswers?: string[];
      readonly explanation?: string;
    }>;
  }> {
    const parsed = ParticipantMyResultsRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new GameRoomError('INVALID_SESSION', 'sessionToken or reconnectToken is required', 401);
    }

    const state = this.getMatchStateOrThrow();
    const nowMs = Date.now();
    const authRes = await this.authenticateSessionToken({
      sessionToken: parsed.data.sessionToken,
      reconnectToken: parsed.data.reconnectToken,
      nowMs,
    });
    if (!authRes.session) {
      throw new GameRoomError(
        authRes.expired ? 'SESSION_EXPIRED' : 'INVALID_SESSION',
        authRes.expired ? 'Session or reconnect token has expired' : 'Unknown or revoked session token',
        401,
      );
    }
    if (authRes.session.role !== 'PLAYER') {
      throw new GameRoomError('FORBIDDEN', 'Participant results are scoped to PLAYER sessions', 403);
    }

    const participantId = authRes.session.principal_id;
    const pRows = this.sql
      .exec<ParticipantRow>('SELECT * FROM participants WHERE participant_id = ?', participantId)
      .toArray();
    if (pRows.length === 0) {
      throw new GameRoomError('NOT_FOUND', 'Participant record not found', 404);
    }
    const pRow = pRows[0];
    if (parsed.data.studentId !== undefined) {
      const providedId = parsed.data.studentId.trim().toUpperCase();
      if (!constantTimeEqual(providedId, pRow.student_id.toUpperCase())) {
        throw new GameRoomError(
          'STUDENT_IDENTITY_MISMATCH',
          'Provided Student ID does not match the authenticated participant session',
          403,
        );
      }
    }

    const revealed = this.canRevealScoresToPlayer(state);
    const answersRevealed = this.canRevealAnswersToPlayer(state);
    const fullLeaderboard = this.buildLeaderboard(true);
    const myRankEntry = fullLeaderboard.find((e) => e.participantId === participantId) ?? null;

    const myResult = {
      ...toPublicParticipant(pRow, myRankEntry?.connected ?? false, revealed),
      rank: revealed ? (myRankEntry?.rank ?? null) : null,
      totalParticipants: fullLeaderboard.length,
    };

    const winners = !revealed
      ? []
      : state.result_reveal_policy === 'WINNERS_ONLY'
        ? fullLeaderboard.filter((e) => e.rank <= 3)
        : fullLeaderboard.slice(0, MAX_PLAYER_LEADERBOARD_ENTRIES);

    const tugState =
      state.game_type === 'TUG_OF_WAR' && revealed ? this.buildTugLiveState(state) : undefined;

    const questions = this.sql
      .exec<QuestionRow>('SELECT * FROM match_questions ORDER BY question_index ASC')
      .toArray();
    const answers = this.sql
      .exec<AcceptedAnswerRow>(
        'SELECT * FROM accepted_answers WHERE participant_id = ?',
        participantId,
      )
      .toArray();
    const answerByQId = new Map(answers.map((a) => [a.question_id, a]));

    // For Tug of War UNIQUE_PER_PLAYER, only include the questions allocated to this participant.
    const allocatedOrder =
      state.game_type === 'TUG_OF_WAR' && pRow.question_order_json
        ? new Set(JSON.parse(pRow.question_order_json) as string[])
        : null;

    const reviewQuestions = allocatedOrder
      ? questions.filter((q) => allocatedOrder.has(q.question_id))
      : questions;

    const review = revealed
      ? reviewQuestions.map((q) => {
          const ans = answerByQId.get(q.question_id);
          const qType: QuestionType = q.question_type ?? 'MULTIPLE_CHOICE';
          const acceptedList =
            qType === 'EXACT_MATCH'
              ? q.accepted_answers_json
                ? (JSON.parse(q.accepted_answers_json) as string[])
                : [q.correct_option_id]
              : undefined;
          return {
            questionIndex: q.question_index,
            questionId: q.question_id,
            questionType: qType,
            prompt: q.prompt,
            options: JSON.parse(q.options_json) as Array<{ optionId: string; label: string }>,
            selectedOptionId: ans ? ans.selected_option_id : null,
            answerDurationMs: ans ? ans.answer_duration_ms : null,
            ...(answersRevealed
              ? {
                  isCorrect: ans ? ans.is_correct === 1 : false,
                  scoreDeltaMilli: ans ? ans.score_delta_milli : 0,
                  correctOptionId: q.correct_option_id,
                  ...(acceptedList ? { acceptedAnswers: acceptedList } : {}),
                  explanation: q.explanation,
                }
              : {}),
          };
        })
      : [];

    return {
      matchId: state.match_id,
      title: state.title,
      gameType: state.game_type,
      mode: state.mode,
      status: state.status,
      resultRevealPolicy: state.result_reveal_policy,
      resultsPublished: state.results_published === 1,
      revealed,
      answersRevealed,
      myResult,
      winners,
      ...(tugState ? { tugState } : {}),
      review,
    };
  }

  /**
   * Attempts asynchronous flush of the durable archive outbox and post-archive AP9
   * publish-results synchronization with bounded retry limits.
   * Never throws or alters live match state on DynamoDB outage.
   */
  public async flushArchiveOutbox(): Promise<{
    readonly status: 'NONE' | 'COMPLETED' | 'RETRY_PENDING' | 'PERMANENT_FAILURE';
    readonly attempts: number;
    readonly errorCode?: string;
    readonly publishSyncStatus?: OutboxRow['publish_sync_status'];
  }> {
    const outbox = await this.getArchiveOutboxStatus();
    if (!outbox) {
      return { status: 'NONE', attempts: 0 };
    }
    const state = this.getMatchStateOrThrow();
    const config = this.getMatchConfig(state);
    const nowMs = Date.now();

    if (outbox.status === 'PENDING' || outbox.status === 'RETRY_PENDING') {
      const nextAttempt = outbox.attempts + 1;
      const payload = JSON.parse(outbox.archive_payload_json) as ArchiveMatchInput;

      try {
        const dynamoCtx = createWorkerDynamoContext(this.env);
        const archiveService = new ArchiveService({
          client: dynamoCtx.docClient,
          tables: dynamoCtx.config.tables,
        });
        const res = await archiveService.archiveMatch(payload);

        this.sql.exec(
          `UPDATE archive_outbox
           SET status = 'COMPLETED', attempts = ?, archive_digest = ?, last_error_code = NULL,
               last_error_message = NULL, next_retry_at_ms = NULL, updated_at_ms = ?, completed_at_ms = ?
           WHERE id = 1`,
          nextAttempt,
          res.archiveDigest,
          nowMs,
          nowMs,
        );

        // If results were published while initial archival was in flight, ensure AP9 matches current state.
        if (state.results_published === 1 && payload.summary.publishedVersion < state.published_version) {
          await archiveService.publishResults({
            matchId: state.match_id,
            publishedVersion: state.published_version,
            publishedAt: new Date(state.results_published_at_ms ?? nowMs).toISOString(),
            resultRevealPolicy: state.result_reveal_policy,
          });
          this.sql.exec(
            `UPDATE archive_outbox
             SET publish_sync_status = 'SYNCED', updated_at_ms = ?
             WHERE id = 1`,
            nowMs,
          );
        }

        await this.rescheduleNextAlarm(nowMs);
        return { status: 'COMPLETED', attempts: nextAttempt, publishSyncStatus: 'SYNCED' };
      } catch (err) {
        const classified = classifyAwsError(err);
        const isConfigMissing = (err as { code?: string })?.code === 'INVALID_WORKER_AWS_CONFIG';
        const retryable =
          (classified.retryable || isConfigMissing) && nextAttempt < config.maxArchiveAttempts;
        const errCode = isConfigMissing
          ? 'AWS_CREDENTIALS_NOT_CONFIGURED'
          : !retryable && nextAttempt >= config.maxArchiveAttempts
            ? 'ARCHIVE_MAX_RETRIES_EXCEEDED'
            : classified.code;
        const errMsg = redactSecretPatterns(
          (err as Error)?.message ?? 'Archive flush error',
        ).slice(0, 400);
        const nextStatus = retryable ? 'RETRY_PENDING' : 'PERMANENT_FAILURE';
        const backoffMs = Math.min(300_000, 5_000 * 2 ** Math.min(6, nextAttempt - 1));

        this.sql.exec(
          `UPDATE archive_outbox
           SET status = ?, attempts = ?, last_error_code = ?, last_error_message = ?,
               next_retry_at_ms = ?, updated_at_ms = ?
           WHERE id = 1`,
          nextStatus,
          nextAttempt,
          errCode,
          errMsg,
          retryable ? nowMs + backoffMs : null,
          nowMs,
        );
        await this.rescheduleNextAlarm(nowMs);
        return { status: nextStatus, attempts: nextAttempt, errorCode: errCode };
      }
    }

    // Handle post-archive AP9 PUBLISH_RESULTS sync when archive already completed earlier
    if (outbox.status === 'COMPLETED' && outbox.publish_sync_status === 'PENDING') {
      const nextPubAttempt = outbox.publish_sync_attempts + 1;
      try {
        const dynamoCtx = createWorkerDynamoContext(this.env);
        const archiveService = new ArchiveService({
          client: dynamoCtx.docClient,
          tables: dynamoCtx.config.tables,
        });
        await archiveService.publishResults({
          matchId: state.match_id,
          publishedVersion: state.published_version,
          publishedAt: new Date(state.results_published_at_ms ?? nowMs).toISOString(),
          resultRevealPolicy: state.result_reveal_policy,
        });
        this.sql.exec(
          `UPDATE archive_outbox
           SET publish_sync_status = 'SYNCED', publish_sync_attempts = ?,
               publish_next_retry_at_ms = NULL, updated_at_ms = ?
           WHERE id = 1`,
          nextPubAttempt,
          nowMs,
        );
        await this.rescheduleNextAlarm(nowMs);
        return {
          status: 'COMPLETED',
          attempts: outbox.attempts,
          publishSyncStatus: 'SYNCED',
        };
      } catch (err) {
        const classified = classifyAwsError(err);
        const isConfigMissing = (err as { code?: string })?.code === 'INVALID_WORKER_AWS_CONFIG';
        const retryable =
          (classified.retryable || isConfigMissing) && nextPubAttempt < config.maxArchiveAttempts;
        const nextPubStatus = retryable ? 'PENDING' : 'PERMANENT_FAILURE';
        const errCode = isConfigMissing ? 'AWS_CREDENTIALS_NOT_CONFIGURED' : classified.code;
        const errMsg = redactSecretPatterns(
          (err as Error)?.message ?? 'Publish sync error',
        ).slice(0, 400);
        const backoffMs = Math.min(300_000, 5_000 * 2 ** Math.min(6, nextPubAttempt - 1));

        this.sql.exec(
          `UPDATE archive_outbox
           SET publish_sync_status = ?, publish_sync_attempts = ?, publish_next_retry_at_ms = ?,
               last_error_code = ?, last_error_message = ?, updated_at_ms = ?
           WHERE id = 1`,
          nextPubStatus,
          nextPubAttempt,
          retryable ? nowMs + backoffMs : null,
          errCode,
          errMsg,
          nowMs,
        );
        await this.rescheduleNextAlarm(nowMs);
        return {
          status: 'COMPLETED',
          attempts: outbox.attempts,
          errorCode: errCode,
          publishSyncStatus: nextPubStatus,
        };
      }
    }

    return {
      status: outbox.status,
      attempts: outbox.attempts,
      publishSyncStatus: outbox.publish_sync_status,
    };
  }

  /**
   * Handles WebSocket upgrades using Cloudflare's WebSocket Hibernation API.
   * Rejects query-parameter bearer tokens; clients authenticate via `auth.hello`.
   */
  public override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    if (url.searchParams.has('sessionToken') || url.searchParams.has('reconnectToken')) {
      return Response.json(
        {
          error: {
            code: 'QUERY_TOKEN_FORBIDDEN',
            message: 'Session and reconnect tokens must not be passed in URL query parameters; authenticate via auth.hello',
          },
        },
        { status: 400 },
      );
    }

    const stateRows = this.sql
      .exec<MatchStateRow>('SELECT * FROM match_state WHERE id = 1')
      .toArray();
    if (stateRows.length === 0) {
      return Response.json({ error: { code: 'NOT_FOUND', message: 'Match not found' } }, { status: 404 });
    }
    const state = stateRows[0];
    const config = this.getMatchConfig(state);
    const nowMs = Date.now();
    const connectionId = generateSafeId('ws', 6);
    const authDeadlineMs = nowMs + config.unauthHandshakeTimeoutMs;

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    const pendingAttachment: WebSocketSessionAttachment = {
      connectionId,
      sessionId: 'pending',
      role: 'PLAYER',
      principalId: 'pending',
      matchId: state.match_id,
      authenticated: false,
      connectedAtMs: nowMs,
      authDeadlineMs,
    };
    this.ctx.acceptWebSocket(server, [`conn:${connectionId}`]);
    server.serializeAttachment(pendingAttachment);
    await this.rescheduleNextAlarm(nowMs);

    return new Response(null, { status: 101, webSocket: client });
  }

  private async authenticateSessionToken(params: {
    readonly sessionToken?: string;
    readonly reconnectToken?: string;
    readonly nowMs: number;
  }): Promise<{ readonly session: SessionRow | null; readonly expired: boolean }> {
    if (params.sessionToken) {
      const hash = await sha256Hex(params.sessionToken);
      const rows = this.sql
        .exec<SessionRow>(
          'SELECT * FROM sessions WHERE session_token_hash = ? AND revoked_at_ms IS NULL',
          hash,
        )
        .toArray();
      if (rows.length === 0) {
        return { session: null, expired: false };
      }
      const s = rows[0];
      if (
        s.session_token_expires_at_ms !== null &&
        s.session_token_expires_at_ms <= params.nowMs
      ) {
        return { session: null, expired: true };
      }
      return { session: s, expired: false };
    }
    if (params.reconnectToken) {
      const hash = await sha256Hex(params.reconnectToken);
      const rows = this.sql
        .exec<SessionRow>(
          'SELECT * FROM sessions WHERE reconnect_token_hash = ? AND revoked_at_ms IS NULL',
          hash,
        )
        .toArray();
      if (rows.length === 0) {
        return { session: null, expired: false };
      }
      const s = rows[0];
      if (s.reconnect_token_expires_at_ms === null || s.reconnect_token_expires_at_ms <= params.nowMs) {
        return { session: null, expired: true };
      }
      return { session: s, expired: false };
    }
    return { session: null, expired: false };
  }

  /**
   * Hibernation wake-up handler for inbound WebSocket messages.
   * Reconstructs state purely from SQLite and `ws.deserializeAttachment()`.
   */
  public override async webSocketMessage(
    ws: WebSocket,
    rawMessage: string | ArrayBuffer,
  ): Promise<void> {
    const nowMs = Date.now();
    const state = this.getMatchStateOrThrow();
    const attachment = ws.deserializeAttachment() as WebSocketSessionAttachment | null;

    if (
      attachment &&
      !attachment.authenticated &&
      attachment.authDeadlineMs !== undefined &&
      nowMs > attachment.authDeadlineMs
    ) {
      this.sendWs(ws, {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: state.match_id,
        type: 'error',
        code: 'AUTH_TIMEOUT',
        message: 'Unauthenticated WebSocket handshake timed out',
        retryable: false,
      });
      try {
        ws.close(4008, 'Authentication timeout');
      } catch {
        // Ignore already closing socket.
      }
      return;
    }

    const rateKey = attachment?.authenticated
      ? attachment.sessionId
      : `unauth:${attachment?.connectionId ?? 'unknown'}`;

    if (!this.wsRateLimiter.allow(rateKey, nowMs)) {
      this.sendWs(ws, {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: state.match_id,
        type: 'error',
        code: 'RATE_LIMITED',
        message: 'Too many WebSocket messages; slow down',
        retryable: true,
      });
      return;
    }

    const parsed = parseClientWsMessage(rawMessage);
    if (!parsed.ok) {
      this.sendWs(ws, {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: state.match_id,
        type: 'error',
        code: parsed.code,
        message: parsed.message,
        retryable: false,
      });
      if (parsed.code === 'MESSAGE_TOO_LARGE') {
        try {
          ws.close(1009, 'Message too large');
        } catch {
          // Ignore closing error.
        }
      }
      return;
    }

    const msg: ClientWsMessage = parsed.message;
    if (msg.matchId !== state.match_id) {
      this.sendWs(ws, {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: state.match_id,
        type: 'error',
        code: 'MATCH_ISOLATION_VIOLATION',
        message: 'Message matchId does not match this GameRoom',
        retryable: false,
        correlationMessageId: msg.messageId,
      });
      return;
    }

    if (msg.type === 'ping') {
      this.sendWs(ws, {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: state.match_id,
        type: 'pong',
        serverNowMs: nowMs,
        ...(msg.clientSentAtMs !== undefined ? { clientSentAtMs: msg.clientSentAtMs } : {}),
      });
      return;
    }

    if (msg.type === 'auth.hello') {
      const authRes = await this.authenticateSessionToken({
        sessionToken: msg.sessionToken,
        reconnectToken: msg.reconnectToken,
        nowMs,
      });
      if (!authRes.session) {
        this.sendWs(ws, {
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: generateSafeId('msg', 6),
          matchId: state.match_id,
          type: 'error',
          code: authRes.expired ? 'SESSION_EXPIRED' : 'INVALID_SESSION',
          message: authRes.expired
            ? 'Session or reconnect token has expired'
            : 'Session or reconnect token is invalid or revoked',
          retryable: false,
          correlationMessageId: msg.messageId,
        });
        try {
          ws.close(4001, 'Invalid session');
        } catch {
          // Ignore closing error.
        }
        return;
      }

      const session = authRes.session;
      const config = this.getMatchConfig(state);
      const sessionExpiresAt = nowMs + config.sessionTokenTtlMs;
      const reconnectExpiresAt = nowMs + config.reconnectTokenTtlMs;

      let returnedReconnectToken: string;
      if (msg.reconnectToken) {
        returnedReconnectToken = msg.reconnectToken;
        this.sql.exec(
          `UPDATE sessions
           SET connected = 1, last_seen_at_ms = ?,
               session_token_expires_at_ms = ?,
               reconnect_token_expires_at_ms = ?
           WHERE session_id = ?`,
          nowMs,
          sessionExpiresAt,
          reconnectExpiresAt,
          session.session_id,
        );
      } else {
        // Rotate reconnect token and always persist its hash so returned token matches SQLite.
        const freshReconnectToken = generateSecureToken(32);
        const freshReconnectHash = await sha256Hex(freshReconnectToken);
        returnedReconnectToken = freshReconnectToken;
        this.sql.exec(
          `UPDATE sessions
           SET connected = 1, last_seen_at_ms = ?,
               session_token_expires_at_ms = ?,
               reconnect_token_hash = ?,
               reconnect_token_expires_at_ms = ?
           WHERE session_id = ?`,
          nowMs,
          sessionExpiresAt,
          freshReconnectHash,
          reconnectExpiresAt,
          session.session_id,
        );
      }

      const newAttachment: WebSocketSessionAttachment = {
        connectionId: attachment?.connectionId ?? generateSafeId('ws', 6),
        sessionId: session.session_id,
        role: session.role,
        principalId: session.principal_id,
        matchId: state.match_id,
        authenticated: true,
        connectedAtMs: nowMs,
      };
      if (session.role === 'PLAYER') {
        this.sql.exec(
          'UPDATE participants SET disconnected_at_ms = NULL WHERE participant_id = ?',
          session.principal_id,
        );
      }
      ws.serializeAttachment(newAttachment);
      await this.rescheduleNextAlarm(nowMs);

      this.sendWs(ws, {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: state.match_id,
        type: 'auth.validated',
        eventSeq: state.event_seq,
        sessionId: session.session_id,
        role: session.role,
        principalId: session.principal_id,
        reconnectToken: returnedReconnectToken,
        reconnectTokenExpiresAtMs: reconnectExpiresAt,
        serverNowMs: nowMs,
      });
      this.sendWs(ws, this.buildReconnectSnapshot(session.role, session.principal_id, nowMs));

      if (session.role === 'PLAYER') {
        const playerRows = this.sql
          .exec<ParticipantRow>('SELECT * FROM participants WHERE participant_id = ?', session.principal_id)
          .toArray();
        if (playerRows.length > 0) {
          this.broadcastMessage(
            {
              protocolVersion: WS_PROTOCOL_VERSION,
              messageId: generateSafeId('msg', 6),
              matchId: state.match_id,
              type: 'player.joined',
              eventSeq: state.event_seq,
              participant: toPublicParticipant(playerRows[0], true, true),
            },
            'HOST',
          );
        }
      }
      return;
    }

    if (!attachment?.authenticated) {
      this.sendWs(ws, {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: state.match_id,
        type: 'error',
        code: 'UNAUTHORIZED',
        message: 'WebSocket connection must authenticate with auth.hello first',
        retryable: false,
        correlationMessageId: msg.messageId,
      });
      return;
    }

    // Re-verify session existence, revocation, and expiry against SQLite on every wake-up/message.
    const activeSessionRows = this.sql
      .exec<SessionRow>('SELECT * FROM sessions WHERE session_id = ?', attachment.sessionId)
      .toArray();
    if (activeSessionRows.length === 0 || activeSessionRows[0].revoked_at_ms !== null) {
      this.sendWs(ws, {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: state.match_id,
        type: 'error',
        code: 'INVALID_SESSION',
        message: 'Session revoked or missing',
        retryable: false,
        correlationMessageId: msg.messageId,
      });
      try {
        ws.close(4001, 'Session revoked');
      } catch {
        // Ignore closing error.
      }
      return;
    }
    const sessionRow = activeSessionRows[0];
    if (
      sessionRow.session_token_expires_at_ms !== null &&
      sessionRow.session_token_expires_at_ms <= nowMs
    ) {
      this.sendWs(ws, {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: generateSafeId('msg', 6),
        matchId: state.match_id,
        type: 'error',
        code: 'SESSION_EXPIRED',
        message: 'Session expired; reconnect required',
        retryable: false,
        correlationMessageId: msg.messageId,
      });
      try {
        ws.close(4001, 'Session expired');
      } catch {
        // Ignore closing error.
      }
      return;
    }

    this.sql.exec(
      'UPDATE sessions SET connected = 1, last_seen_at_ms = ? WHERE session_id = ?',
      nowMs,
      attachment.sessionId,
    );

    if (msg.type === 'player.ready') {
      if (attachment.role !== 'PLAYER') {
        return;
      }
      this.sql.exec(
        'UPDATE participants SET ready = ? WHERE participant_id = ?',
        msg.ready ? 1 : 0,
        attachment.principalId,
      );
      this.broadcastLobbySnapshots(state, state.event_seq);
      return;
    }

    if (msg.type === 'player.visibility') {
      if (attachment.role !== 'PLAYER') {
        return;
      }
      // Best-effort integrity signal ONLY: never auto-submit answers on visibility change.
      if (msg.state === 'HIDDEN') {
        this.sql.exec(
          'UPDATE participants SET visibility_change_count = visibility_change_count + 1 WHERE participant_id = ?',
          attachment.principalId,
        );
      }
      return;
    }

    if (msg.type === 'player.answer') {
      if (attachment.role !== 'PLAYER') {
        this.sendWs(ws, {
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: generateSafeId('msg', 6),
          matchId: state.match_id,
          type: 'error',
          code: 'FORBIDDEN',
          message: 'Only PLAYER sessions may submit answers',
          retryable: false,
          correlationMessageId: msg.messageId,
        });
        return;
      }

      const res = await this.submitAnswer({
        participantId: attachment.principalId,
        questionId: msg.questionId,
        selectedOptionId: msg.selectedOptionId,
        idempotencyKey: msg.idempotencyKey,
      });

      if (res.accepted) {
        this.sendWs(ws, {
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: generateSafeId('msg', 6),
          matchId: state.match_id,
          type: 'answer.accepted',
          eventSeq: res.eventSeq,
          participantId: attachment.principalId,
          questionId: msg.questionId,
          selectedOptionId: msg.selectedOptionId,
          idempotencyKey: msg.idempotencyKey,
          acceptedAtMs: res.acceptedAtMs,
          answerDurationMs: res.answerDurationMs,
          duplicate: res.duplicate,
          ...(res.isCorrect !== undefined ? { isCorrect: res.isCorrect } : {}),
          ...(res.scoreDeltaMilli !== undefined ? { scoreDeltaMilli: res.scoreDeltaMilli } : {}),
          ...(res.nextQuestion !== undefined ? { nextQuestion: res.nextQuestion } : {}),
          ...(res.participantCompleted !== undefined
            ? { participantCompleted: res.participantCompleted }
            : {}),
        });
      } else {
        this.sendWs(ws, {
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: generateSafeId('msg', 6),
          matchId: state.match_id,
          type: 'answer.rejected',
          eventSeq: res.eventSeq,
          questionId: msg.questionId,
          idempotencyKey: msg.idempotencyKey,
          reasonCode: res.reasonCode,
          message: res.message,
        });
      }
      return;
    }

    if (msg.type === 'host.command') {
      if (attachment.role !== 'HOST') {
        this.sendWs(ws, {
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: generateSafeId('msg', 6),
          matchId: state.match_id,
          type: 'error',
          code: 'FORBIDDEN',
          message: 'Host command requires authenticated HOST session',
          retryable: false,
          correlationMessageId: msg.messageId,
        });
        return;
      }

      try {
        await this.executeHostCommand({
          adminId: attachment.principalId,
          command: {
            commandId: msg.commandId,
            command: msg.command,
            expectedEventSeq: msg.expectedEventSeq,
            questionIndex: msg.questionIndex,
            timeLimitSecOverride: msg.timeLimitSecOverride,
            recoveryAction: msg.recoveryAction,
            reason: msg.reason,
            resultRevealPolicy: msg.resultRevealPolicy,
          },
        });
      } catch (err) {
        const roomErr = err as GameRoomError;
        this.sendWs(ws, {
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: generateSafeId('msg', 6),
          matchId: state.match_id,
          type: 'error',
          code: roomErr.code ?? 'INTERNAL_ERROR',
          message: roomErr.message ?? 'Host command failed',
          retryable: false,
          correlationMessageId: msg.messageId,
        });
      }
    }
  }

  public override async webSocketClose(
    ws: WebSocket,
    _code: number,
    _reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    this.handleSocketDisconnect(ws);
  }

  public override async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    this.handleSocketDisconnect(ws);
  }

  private handleSocketDisconnect(ws: WebSocket): void {
    const att = ws.deserializeAttachment() as WebSocketSessionAttachment | null;
    if (!att) {
      return;
    }
    this.wsRateLimiter.clear(
      att.authenticated ? att.sessionId : `unauth:${att.connectionId}`,
    );

    if (!att.authenticated) {
      return;
    }

    const otherSameSession = this.ctx
      .getWebSockets()
      .some((other) => {
        if (other === ws) return false;
        const otherAtt = other.deserializeAttachment() as WebSocketSessionAttachment | null;
        return otherAtt?.authenticated && otherAtt.sessionId === att.sessionId;
      });
    if (otherSameSession) {
      return;
    }

    const nowMs = Date.now();
    this.sql.exec(
      'UPDATE sessions SET connected = 0, last_seen_at_ms = ? WHERE session_id = ?',
      nowMs,
      att.sessionId,
    );

    if (att.role === 'PLAYER') {
      this.sql.exec(
        'UPDATE participants SET disconnected_at_ms = ? WHERE participant_id = ?',
        nowMs,
        att.principalId,
      );
      const stateRows = this.sql
        .exec<MatchStateRow>('SELECT * FROM match_state WHERE id = 1')
        .toArray();
      if (stateRows.length > 0) {
        const disconnectMsg: ServerWsMessage = {
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: generateSafeId('msg', 6),
          matchId: stateRows[0].match_id,
          type: 'player.disconnected',
          eventSeq: stateRows[0].event_seq,
          participantId: att.principalId,
          disconnectedAtMs: nowMs,
        };
        this.broadcastMessage(disconnectMsg, 'HOST');
        if (stateRows[0].game_type === 'TUG_OF_WAR') {
          this.broadcastMessage(disconnectMsg, 'PLAYER');
        }
      }
    }
  }

  /**
   * Durable Object Alarm handler: enforces server round deadlines, closes timed-out
   * unauthenticated WebSockets, reconciles stale sessions/coordinator status, and
   * processes async archive outbox retries.
   */
  public override async alarm(): Promise<void> {
    const nowMs = Date.now();
    const stateRows = this.sql
      .exec<MatchStateRow>('SELECT * FROM match_state WHERE id = 1')
      .toArray();
    if (stateRows.length === 0) {
      return;
    }

    const state = stateRows[0];
    const config = this.getMatchConfig(state);
    const round = this.getActiveRound();
    let syncNeeded: { status: MatchStatus; endedAtMs?: number | null } | null = null;
    const broadcasts: ServerWsMessage[] = [];
    let shouldForcePostQuestionLeaderboard = false;

    // 1. Close unauthenticated sockets past handshake timeout
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WebSocketSessionAttachment | null;
      if (att && !att.authenticated && att.authDeadlineMs !== undefined && nowMs >= att.authDeadlineMs) {
        this.sendWs(ws, {
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: generateSafeId('msg', 6),
          matchId: state.match_id,
          type: 'error',
          code: 'AUTH_TIMEOUT',
          message: 'Unauthenticated WebSocket handshake timed out',
          retryable: false,
        });
        try {
          ws.close(4008, 'Authentication timeout');
        } catch {
          // Ignore closing error.
        }
      }
    }

    // 2. Reconcile stale connected SQLite flags
    this.reconcileAndGetConnectedPlayers();

    // 3. Enforce Custom Mode whole-quiz timer deadline if set
    if (
      state.mode === 'CUSTOM' &&
      state.status === 'IN_PROGRESS' &&
      state.match_deadline_at_ms !== null &&
      nowMs >= state.match_deadline_at_ms
    ) {
      this.ctx.storage.transactionSync(() => {
        this.completeMatchInTx(nowMs);
        const refreshed = this.getMatchStateOrThrow();
        const seq = this.appendEventInTx(
          'match.completed',
          { reason: 'WHOLE_QUIZ_TIMER_EXPIRED' },
          nowMs,
        );
        this.saveRecoverySnapshotInTx(seq, 'COMPLETED', nowMs);
        syncNeeded = { status: 'COMPLETED', endedAtMs: refreshed.completed_at_ms ?? nowMs };
        shouldForcePostQuestionLeaderboard = true;
        broadcasts.push({
          protocolVersion: WS_PROTOCOL_VERSION,
          messageId: generateSafeId('msg', 6),
          matchId: state.match_id,
          type: 'match.state',
          eventSeq: seq,
          status: 'COMPLETED',
          currentQuestionIndex: refreshed.current_question_index,
          interruptedReason: null,
          resultsPublished: refreshed.results_published === 1,
          serverNowMs: nowMs,
        });
      });
    } else if (
      state.status === 'IN_PROGRESS' &&
      round &&
      round.round_status === 'ACTIVE' &&
      round.deadline_at_ms !== null &&
      nowMs >= round.deadline_at_ms
    ) {
      const overdueMs = nowMs - round.deadline_at_ms;
      this.ctx.storage.transactionSync(() => {
        if (overdueMs > config.staleInterruptionThresholdMs) {
          const rem = Math.max(0, round.remaining_ms_on_pause ?? 0);
          const matchRemOnInterrupt = this.computeMatchRemainingMs(state, nowMs);
          this.sql.exec(
            "UPDATE match_state SET status = 'INTERRUPTED', interrupted_reason = 'MISSED_DEADLINE_RECOVERY_REQUIRED', coordinator_sync_pending = 1, paused_at_ms = COALESCE(paused_at_ms, ?), match_remaining_ms_on_pause = ?, match_deadline_at_ms = NULL WHERE id = 1",
            nowMs,
            matchRemOnInterrupt,
          );
          this.sql.exec(
            'UPDATE active_round SET remaining_ms_on_pause = ?, deadline_at_ms = NULL WHERE id = 1',
            rem,
          );
          const seq = this.appendEventInTx(
            'match.interrupted',
            { reason: 'MISSED_DEADLINE_RECOVERY_REQUIRED', overdueMs },
            nowMs,
          );
          this.saveRecoverySnapshotInTx(seq, 'INTERRUPTED', nowMs);
          syncNeeded = { status: 'INTERRUPTED' };
          broadcasts.push({
            protocolVersion: WS_PROTOCOL_VERSION,
            messageId: generateSafeId('msg', 6),
            matchId: state.match_id,
            type: 'match.state',
            eventSeq: seq,
            status: 'INTERRUPTED',
            currentQuestionIndex: state.current_question_index,
            interruptedReason: 'MISSED_DEADLINE_RECOVERY_REQUIRED',
            resultsPublished: state.results_published === 1,
            serverNowMs: nowMs,
          });
        } else {
          this.sql.exec(
            "UPDATE active_round SET round_status = 'CLOSED', closed_at_ms = ? WHERE id = 1",
            nowMs,
          );
          if (state.game_type === 'TUG_OF_WAR') {
            this.sql.exec(
              `UPDATE participants
               SET unanswered_count = MAX(0, ? - (correct_count + wrong_count)),
                   finished_at_ms = COALESCE(finished_at_ms, ?)`,
              this.getQuestionCount(),
              nowMs,
            );
          } else if (state.mode === 'COMPETITION') {
            this.sql.exec(
              'UPDATE participants SET unanswered_count = MAX(0, ? - (correct_count + wrong_count))',
              round.question_index + 1,
            );
          }
          shouldForcePostQuestionLeaderboard = true;
          const seq = this.appendEventInTx(
            'timer.expired',
            { questionIndex: round.question_index, questionId: round.question_id },
            nowMs,
          );
          broadcasts.push({
            protocolVersion: WS_PROTOCOL_VERSION,
            messageId: generateSafeId('msg', 6),
            matchId: state.match_id,
            type: 'timer.sync',
            eventSeq: seq,
            questionIndex: round.question_index,
            questionId: round.question_id,
            roundStatus: 'CLOSED',
            deadlineAtMs: round.deadline_at_ms,
            remainingMs: 0,
            serverNowMs: nowMs,
          });
        }
      });
    }

    const latestAfterAlarm = this.getMatchStateOrThrow();
    for (const msg of broadcasts) {
      this.broadcastServerMessageWithPrivacy(msg, latestAfterAlarm);
    }

    this.flushCoalescedLeaderboard(nowMs, {
      force: shouldForcePostQuestionLeaderboard,
      includePlayers: shouldForcePostQuestionLeaderboard,
    });

    if (syncNeeded || state.coordinator_sync_pending === 1) {
      const latest = this.getMatchStateOrThrow();
      const isTerminal = latest.status === 'COMPLETED' || latest.status === 'CANCELLED';
      await this.syncCoordinatorBestEffort({
        matchId: latest.match_id,
        status: latest.status,
        updatedAtMs: nowMs,
        endedAtMs: isTerminal ? latest.completed_at_ms ?? nowMs : null,
      });
    }

    await this.flushArchiveOutbox();
    await this.rescheduleNextAlarm(nowMs);
  }

  public async verifyAdminForHost(token: string | null): Promise<string> {
    const principal = await verifyAdminToken({
      token,
      secret: this.env.ADMIN_AUTH_SECRET,
    });
    return principal.adminId;
  }
}

export { MAX_WS_MESSAGE_BYTES };
