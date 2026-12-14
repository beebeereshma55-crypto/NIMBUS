export interface SqlStorageLike {
  exec<T extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...bindings: unknown[]
  ): {
    toArray(): T[];
    one(): T;
  };
}

export interface SqlMigration {
  readonly version: number;
  readonly description: string;
  readonly statements: readonly string[];
}

/**
 * Versioned SQLite migrations for the singleton GameCoordinator Durable Object.
 *
 * Tables:
 * - schema_migrations: Tracks applied schema versions idempotently.
 * - matches_registry: Authoritative registry of matches and global single-active-match partial unique constraint.
 * - coordinator_idempotency: Caches create-match responses by requestId to reject duplicate creation races.
 */
export const COORDINATOR_MIGRATIONS: readonly SqlMigration[] = [
  {
    version: 1,
    description: 'Initial GameCoordinator registry and idempotency tables',
    statements: [
      `CREATE TABLE IF NOT EXISTS matches_registry (
        match_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('CREATED', 'LOBBY', 'IN_PROGRESS', 'PAUSED', 'INTERRUPTED', 'COMPLETED', 'CANCELLED')
        ),
        created_by_admin_id TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        ended_at_ms INTEGER
      );`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_single_active_match
        ON matches_registry ((1))
        WHERE status IN ('CREATED', 'LOBBY', 'IN_PROGRESS', 'PAUSED', 'INTERRUPTED');`,
      `CREATE INDEX IF NOT EXISTS idx_matches_created_at
        ON matches_registry (created_at_ms DESC);`,
      `CREATE TABLE IF NOT EXISTS coordinator_idempotency (
        request_id TEXT PRIMARY KEY,
        admin_id TEXT NOT NULL,
        match_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        response_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        FOREIGN KEY (match_id) REFERENCES matches_registry(match_id) ON DELETE CASCADE
      );`,
    ],
  },
  {
    version: 2,
    description: 'Add admin token revocation list and durable Tug unique allocation rotation counter',
    statements: [
      `CREATE TABLE IF NOT EXISTS revoked_admin_tokens (
        token_key TEXT PRIMARY KEY,
        admin_id TEXT NOT NULL,
        revoked_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_revoked_admin_expires
        ON revoked_admin_tokens (expires_at_ms ASC);`,
      `CREATE TABLE IF NOT EXISTS coordinator_counters (
        name TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      );`,
    ],
  },
  {
    version: 3,
    description: 'Add single-administrator password credential, server-side sessions, and persistent login rate limits',
    statements: [
      `CREATE TABLE IF NOT EXISTS admin_credentials (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        admin_id TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        password_version INTEGER NOT NULL DEFAULT 1,
        initialized_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );`,
      `CREATE TABLE IF NOT EXISTS admin_sessions (
        session_id TEXT PRIMARY KEY,
        session_token_hash TEXT NOT NULL UNIQUE,
        admin_id TEXT NOT NULL,
        password_version INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        revoked_at_ms INTEGER
      );`,
      `CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires
        ON admin_sessions (expires_at_ms ASC);`,
      `CREATE TABLE IF NOT EXISTS admin_login_rate_limits (
        rate_key TEXT PRIMARY KEY,
        failed_count INTEGER NOT NULL DEFAULT 0,
        window_started_at_ms INTEGER NOT NULL,
        locked_until_ms INTEGER NOT NULL DEFAULT 0,
        updated_at_ms INTEGER NOT NULL
      );`,
    ],
  },
];

/**
 * Versioned SQLite migrations for each per-match GameRoom Durable Object.
 *
 * Tables:
 * - schema_migrations: Applied schema version log.
 * - match_state: Singleton match metadata, lifecycle status, reveal policy, and monotonic event_seq.
 * - match_questions: Immutable question snapshot copied at match initialization.
 * - participants: Match-scoped participant profiles, 7-digit studentId uniqueness, and aggregate scores.
 * - sessions: Host and student authentication/reconnect token hashes and connection flags.
 * - active_round: Authoritative server deadline, round status, and pause remainder for the current question.
 * - accepted_answers: Idempotent, uniquely constrained (participant_id, question_id) answer records.
 * - idempotency_records: Deduplication cache for host commands and answer submissions.
 * - match_events: Ordered monotonic event audit log for reconnection and recovery verification.
 * - recovery_snapshots: Periodic/transition state snapshots for interruption recovery.
 * - archive_outbox: Durable local archive payload and retry metadata for asynchronous DynamoDB archival.
 */
export const GAME_ROOM_MIGRATIONS: readonly SqlMigration[] = [
  {
    version: 1,
    description: 'Initial GameRoom authoritative match engine schema',
    statements: [
      `CREATE TABLE IF NOT EXISTS match_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        match_id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        game_type TEXT NOT NULL CHECK (game_type IN ('LIVE_QUIZ', 'TUG_OF_WAR')),
        mode TEXT NOT NULL CHECK (mode IN ('COMPETITION', 'CUSTOM')),
        status TEXT NOT NULL CHECK (
          status IN ('CREATED', 'LOBBY', 'IN_PROGRESS', 'PAUSED', 'INTERRUPTED', 'COMPLETED', 'CANCELLED')
        ),
        result_reveal_policy TEXT NOT NULL CHECK (
          result_reveal_policy IN ('IMMEDIATE', 'SCORE_ONLY', 'AFTER_MATCH_END', 'AFTER_ADMIN_PUBLISH', 'WINNERS_ONLY')
        ),
        results_published INTEGER NOT NULL DEFAULT 0 CHECK (results_published IN (0, 1)),
        results_published_at_ms INTEGER,
        published_version INTEGER NOT NULL DEFAULT 0,
        created_by_admin_id TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        started_at_ms INTEGER,
        completed_at_ms INTEGER,
        paused_at_ms INTEGER,
        interrupted_reason TEXT,
        event_seq INTEGER NOT NULL DEFAULT 0,
        current_question_index INTEGER NOT NULL DEFAULT -1,
        config_json TEXT NOT NULL
      );`,
      `CREATE TABLE IF NOT EXISTS match_questions (
        question_index INTEGER PRIMARY KEY,
        question_id TEXT NOT NULL UNIQUE,
        prompt TEXT NOT NULL,
        options_json TEXT NOT NULL,
        correct_option_id TEXT NOT NULL,
        explanation TEXT NOT NULL,
        time_limit_sec INTEGER NOT NULL CHECK (time_limit_sec > 0),
        base_points INTEGER NOT NULL CHECK (base_points >= 0)
      );`,
      `CREATE TABLE IF NOT EXISTS participants (
        participant_id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        student_id TEXT NOT NULL UNIQUE,
        team_id TEXT CHECK (team_id IS NULL OR team_id IN ('A', 'B')),
        score_milli INTEGER NOT NULL DEFAULT 0,
        total_answer_time_ms INTEGER NOT NULL DEFAULT 0,
        correct_count INTEGER NOT NULL DEFAULT 0,
        wrong_count INTEGER NOT NULL DEFAULT 0,
        unanswered_count INTEGER NOT NULL DEFAULT 0,
        visibility_change_count INTEGER NOT NULL DEFAULT 0,
        ready INTEGER NOT NULL DEFAULT 0 CHECK (ready IN (0, 1)),
        joined_at_ms INTEGER NOT NULL,
        finished_at_ms INTEGER
      );`,
      `CREATE INDEX IF NOT EXISTS idx_participants_score
        ON participants (score_milli DESC, total_answer_time_ms ASC, participant_id ASC);`,
      `CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        role TEXT NOT NULL CHECK (role IN ('HOST', 'PLAYER')),
        principal_id TEXT NOT NULL,
        session_token_hash TEXT NOT NULL UNIQUE,
        reconnect_token_hash TEXT UNIQUE,
        reconnect_token_expires_at_ms INTEGER,
        connected INTEGER NOT NULL DEFAULT 0 CHECK (connected IN (0, 1)),
        last_seen_at_ms INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL,
        revoked_at_ms INTEGER
      );`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_principal
        ON sessions (role, principal_id);`,
      `CREATE TABLE IF NOT EXISTS active_round (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        question_index INTEGER NOT NULL,
        question_id TEXT NOT NULL,
        round_status TEXT NOT NULL CHECK (round_status IN ('PENDING', 'ACTIVE', 'CLOSED')),
        started_at_ms INTEGER,
        deadline_at_ms INTEGER,
        remaining_ms_on_pause INTEGER,
        closed_at_ms INTEGER,
        round_version INTEGER NOT NULL DEFAULT 0
      );`,
      `CREATE TABLE IF NOT EXISTS accepted_answers (
        answer_id TEXT PRIMARY KEY,
        participant_id TEXT NOT NULL,
        question_id TEXT NOT NULL,
        question_index INTEGER NOT NULL,
        selected_option_id TEXT NOT NULL,
        is_correct INTEGER NOT NULL CHECK (is_correct IN (0, 1)),
        score_delta_milli INTEGER NOT NULL,
        answer_duration_ms INTEGER NOT NULL CHECK (answer_duration_ms >= 0),
        accepted_at_ms INTEGER NOT NULL,
        idempotency_key TEXT NOT NULL,
        UNIQUE (participant_id, question_id),
        FOREIGN KEY (participant_id) REFERENCES participants(participant_id) ON DELETE CASCADE,
        FOREIGN KEY (question_id) REFERENCES match_questions(question_id) ON DELETE CASCADE
      );`,
      `CREATE INDEX IF NOT EXISTS idx_accepted_answers_question
        ON accepted_answers (question_id, participant_id);`,
      `CREATE TABLE IF NOT EXISTS idempotency_records (
        scope TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        PRIMARY KEY (scope, principal_id, idempotency_key)
      );`,
      `CREATE TABLE IF NOT EXISTS match_events (
        seq INTEGER PRIMARY KEY,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );`,
      `CREATE TABLE IF NOT EXISTS recovery_snapshots (
        snapshot_id INTEGER PRIMARY KEY AUTOINCREMENT,
        seq INTEGER NOT NULL,
        match_status TEXT NOT NULL,
        state_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );`,
      `CREATE TABLE IF NOT EXISTS archive_outbox (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        match_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('PENDING', 'RETRY_PENDING', 'COMPLETED', 'PERMANENT_FAILURE')),
        attempts INTEGER NOT NULL DEFAULT 0,
        archive_payload_json TEXT NOT NULL,
        archive_digest TEXT,
        last_error_code TEXT,
        last_error_message TEXT,
        next_retry_at_ms INTEGER,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        completed_at_ms INTEGER
      );`,
    ],
  },
  {
    version: 2,
    description: 'Add session expiry, command payload hash, coordinator sync flag, leaderboard dirty flag, and publish sync state',
    statements: [
      `ALTER TABLE sessions ADD COLUMN session_token_expires_at_ms INTEGER;`,
      `ALTER TABLE idempotency_records ADD COLUMN payload_hash TEXT;`,
      `ALTER TABLE match_state ADD COLUMN coordinator_sync_pending INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE match_state ADD COLUMN leaderboard_dirty INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE archive_outbox ADD COLUMN publish_sync_status TEXT NOT NULL DEFAULT 'NONE';`,
      `ALTER TABLE archive_outbox ADD COLUMN publish_sync_attempts INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE archive_outbox ADD COLUMN publish_next_retry_at_ms INTEGER;`,
    ],
  },
  {
    version: 3,
    description: 'Add Custom Mode whole-quiz timer deadline and pause-remaining fields',
    statements: [
      `ALTER TABLE match_state ADD COLUMN match_deadline_at_ms INTEGER;`,
      `ALTER TABLE match_state ADD COLUMN match_remaining_ms_on_pause INTEGER;`,
    ],
  },
  {
    version: 4,
    description: 'Add Tug of War participant question order, progress, and disconnect grace fields',
    statements: [
      `ALTER TABLE participants ADD COLUMN question_order_json TEXT;`,
      `ALTER TABLE participants ADD COLUMN current_step_index INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE participants ADD COLUMN current_question_started_at_ms INTEGER;`,
      `ALTER TABLE participants ADD COLUMN disconnected_at_ms INTEGER;`,
    ],
  },
  {
    version: 5,
    description: 'Add question_type, accepted_answers_json, and topic to match_questions',
    statements: [
      `ALTER TABLE match_questions ADD COLUMN question_type TEXT NOT NULL DEFAULT 'MULTIPLE_CHOICE';`,
      `ALTER TABLE match_questions ADD COLUMN accepted_answers_json TEXT;`,
      `ALTER TABLE match_questions ADD COLUMN topic TEXT;`,
    ],
  },
  {
    version: 6,
    description: 'Relax match_state result_reveal_policy check constraint to include WINNERS_ONLY',
    statements: [
      `CREATE TABLE match_state_v6 (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        match_id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        game_type TEXT NOT NULL CHECK (game_type IN ('LIVE_QUIZ', 'TUG_OF_WAR')),
        mode TEXT NOT NULL CHECK (mode IN ('COMPETITION', 'CUSTOM')),
        status TEXT NOT NULL CHECK (
          status IN ('CREATED', 'LOBBY', 'IN_PROGRESS', 'PAUSED', 'INTERRUPTED', 'COMPLETED', 'CANCELLED')
        ),
        result_reveal_policy TEXT NOT NULL CHECK (
          result_reveal_policy IN ('IMMEDIATE', 'SCORE_ONLY', 'AFTER_MATCH_END', 'AFTER_ADMIN_PUBLISH', 'WINNERS_ONLY')
        ),
        results_published INTEGER NOT NULL DEFAULT 0 CHECK (results_published IN (0, 1)),
        results_published_at_ms INTEGER,
        published_version INTEGER NOT NULL DEFAULT 0,
        created_by_admin_id TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        started_at_ms INTEGER,
        completed_at_ms INTEGER,
        paused_at_ms INTEGER,
        interrupted_reason TEXT,
        event_seq INTEGER NOT NULL DEFAULT 0,
        current_question_index INTEGER NOT NULL DEFAULT -1,
        config_json TEXT NOT NULL,
        coordinator_sync_pending INTEGER NOT NULL DEFAULT 0,
        leaderboard_dirty INTEGER NOT NULL DEFAULT 0,
        match_deadline_at_ms INTEGER,
        match_remaining_ms_on_pause INTEGER
      );`,
      `INSERT INTO match_state_v6 SELECT
        id, match_id, title, game_type, mode, status, result_reveal_policy,
        results_published, results_published_at_ms, published_version,
        created_by_admin_id, created_at_ms, started_at_ms, completed_at_ms,
        paused_at_ms, interrupted_reason, event_seq, current_question_index,
        config_json, coordinator_sync_pending, leaderboard_dirty,
        match_deadline_at_ms, match_remaining_ms_on_pause
      FROM match_state;`,
      `DROP TABLE match_state;`,
      `ALTER TABLE match_state_v6 RENAME TO match_state;`,
    ],
  },
  {
    version: 7,
    description: 'Add private match_roster table for authorized CSE/AIML student identity verification',
    statements: [
      `CREATE TABLE IF NOT EXISTS match_roster (
        student_id TEXT PRIMARY KEY,
        full_name TEXT NOT NULL,
        roll_number TEXT,
        branch TEXT,
        section TEXT,
        verified_participant_id TEXT
      );`,
      `CREATE INDEX IF NOT EXISTS idx_match_roster_verified
        ON match_roster (verified_participant_id);`,
    ],
  },
  {
    version: 8,
    description: 'Add private participant registry metadata columns and join attempt audit log',
    statements: [
      `ALTER TABLE participants ADD COLUMN roll_number TEXT;`,
      `ALTER TABLE participants ADD COLUMN branch TEXT;`,
      `ALTER TABLE participants ADD COLUMN section TEXT;`,
      `CREATE TABLE IF NOT EXISTS join_attempts (
        attempt_id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        team_id TEXT,
        reason_code TEXT NOT NULL,
        message TEXT NOT NULL,
        attempted_at_ms INTEGER NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_join_attempts_time
        ON join_attempts (attempted_at_ms DESC);`,
    ],
  },
  {
    version: 9,
    description: 'Add waiting-room participant removal and restoration audit fields',
    statements: [
      `ALTER TABLE participants ADD COLUMN removed_at_ms INTEGER;`,
      `ALTER TABLE participants ADD COLUMN removed_by_admin_id TEXT;`,
    ],
  },
];

/**
 * Versioned SQLite migrations for the singleton QuestionBank Durable Object.
 */
export const QUESTION_BANK_MIGRATIONS: readonly SqlMigration[] = [
  {
    version: 1,
    description: 'Initial QuestionBank SQLite packs table',
    statements: [
      `CREATE TABLE IF NOT EXISTS question_packs (
        pack_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        topic TEXT NOT NULL,
        questions_json TEXT NOT NULL,
        question_count INTEGER NOT NULL,
        created_by_admin_id TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_question_packs_updated
        ON question_packs (updated_at_ms DESC);`,
    ],
  },
];

/**
 * Applies pending SQLite migrations atomically inside a Durable Object storage transaction.
 */
export function runSqliteMigrations(params: {
  readonly sql: SqlStorageLike;
  readonly transactionSync: <T>(fn: () => T) => T;
  readonly migrations: readonly SqlMigration[];
  readonly nowMs?: number;
}): { readonly currentVersion: number; readonly appliedVersions: readonly number[] } {
  const { sql, transactionSync, migrations } = params;
  const nowMs = params.nowMs ?? Date.now();

  sql.exec('PRAGMA foreign_keys = ON;');
  sql.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at_ms INTEGER NOT NULL,
      description TEXT NOT NULL
    );
  `);

  const appliedVersions: number[] = [];
  const row = sql
    .exec<{ max_ver: number | null }>('SELECT MAX(version) AS max_ver FROM schema_migrations')
    .one();
  let currentVersion = row.max_ver ?? 0;

  for (const migration of migrations) {
    if (migration.version <= currentVersion) {
      continue;
    }
    transactionSync(() => {
      for (const stmt of migration.statements) {
        sql.exec(stmt);
      }
      sql.exec(
        'INSERT INTO schema_migrations (version, applied_at_ms, description) VALUES (?, ?, ?)',
        migration.version,
        nowMs,
        migration.description,
      );
    });
    currentVersion = migration.version;
    appliedVersions.push(migration.version);
  }

  return { currentVersion, appliedVersions };
}
