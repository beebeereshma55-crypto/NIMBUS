# NIMBUS Phase 3 Real-Time Engine Architecture

Status: **Implemented locally in `worker/` (`GameCoordinator` + `GameRoom` Durable Objects with SQLite, WebSocket Hibernation, and Durable Object Alarms).**

## 1. Component Overview

- **Cloudflare Worker Entry (`worker/src/worker-entry.ts`)**:
  - Routes HTTP APIs (`/health`, `/api/matches`, `/api/matches/:matchId/*`, including `POST /api/matches/:matchId/sessions/revoke`) and WebSocket upgrades (`/api/matches/:matchId/ws`).
  - Enforces bounded JSON request body sizes (`16 KB` public endpoints, `512 KB` admin endpoints -> `413 PAYLOAD_TOO_LARGE`), `ALLOWED_ORIGINS` validation on WebSocket upgrades (`403 ORIGIN_NOT_ALLOWED`), and rejects query-parameter tokens (`400 QUERY_TOKEN_FORBIDDEN`).
  - Verifies HMAC-SHA256 admin tokens (`ADMIN_AUTH_SECRET`, minimum 16 chars) for all coordinator and host endpoints.
  - Enforces `Cache-Control: no-store` on all API responses.
- **`GameCoordinator` Durable Object (`worker/src/durable-objects/game-coordinator.ts`)**:
  - Global singleton (`idFromName('global')`) backed by Durable Object SQLite (`COORDINATOR_MIGRATIONS`).
  - Enforces **single active match globally** via both transactional queries and SQLite partial unique index `idx_single_active_match`, plus `reconcileActiveMatch()` to heal missed terminal-state syncs or stale `CREATED` reservations (>10 s) while failing closed on transient RPC errors.
  - Guarantees idempotent match creation by `requestId` + canonical SHA-256 `payload_hash` (rejecting payload mismatches with `409 IDEMPOTENCY_KEY_CONFLICT`).
  - Routes host commands to the target `GameRoom` (`env.GAME_ROOM.getByName(matchId)`) and rolls back registry reservations if `GameRoom.initializeMatch` fails.
- **`GameRoom` Durable Object (`worker/src/durable-objects/game-room.ts`)**:
  - One isolated Durable Object instance per `matchId`, sole authoritative source of live match state, participant sessions, deadlines, accepted answers, scores, and monotonic `event_seq`.
  - Uses synchronous SQLite transactions (`this.ctx.storage.transactionSync`) so multi-table state transitions, `payload_hash` command idempotency checks, `unanswered_count` finalization, and `event_seq` increments are atomic and roll back completely on error.
  - Uses Cloudflare WebSocket Hibernation (`acceptWebSocket`, `webSocketMessage`, `webSocketClose`, `webSocketError`, `serializeAttachment`, `deserializeAttachment`), Durable Object Alarms (`setAlarm`, `alarm`) for unauthenticated handshake timeouts, round deadlines, coalesced leaderboard flushes, and archive retries, plus live-socket presence reconciliation (`reconcileAndGetConnectedPlayers`) so zero essential state depends on JS memory.

## 2. Durable Object SQLite Schemas (`worker/src/engine/sqlite-migrations.ts`)

Both Durable Objects run `runSqliteMigrations(...)` inside `ctx.blockConcurrencyWhile(...)` on startup with `PRAGMA foreign_keys = ON`.

### `GameCoordinator` Tables
1. `schema_migrations`: Tracks applied migration versions (`version`, `applied_at_ms`, `description`).
2. `matches_registry`: Global match index (`match_id`, `title`, `status`, `created_by_admin_id`, `created_at_ms`, `updated_at_ms`, `ended_at_ms`) with partial unique index `idx_single_active_match` enforcing at most one row in `('CREATED', 'LOBBY', 'IN_PROGRESS', 'PAUSED', 'INTERRUPTED')`.
3. `coordinator_idempotency`: Stores `request_id`, `payload_hash`, and serialized `response_json` so retries return the original match and concurrent/mutated replays fail cleanly.

### `GameRoom` Tables (Schema `v2`)
1. `schema_migrations`: Schema version log (`v1` base tables + `v2` security/sync columns).
2. `match_state`: Singleton (`id = 1`) storing `match_id`, `title`, `game_type`, `mode`, `status`, `result_reveal_policy`, `results_published`, `published_version`, `event_seq`, `current_question_index`, `interrupted_reason`, `coordinator_sync_pending`, `leaderboard_dirty`, and `config_json`.
3. `match_questions`: Immutable per-match question snapshot (`question_index`, `question_id`, `prompt`, `options_json`, `correct_option_id`, `explanation`, `time_limit_sec`, `base_points`).
4. `participants`: Match-scoped participants (`participant_id`, `display_name`, unique 7-digit `student_id`, `team_id`, `score_milli`, `total_answer_time_ms`, counts including finalized `unanswered_count`, `visibility_change_count`, `ready`).
5. `sessions`: Host and player sessions storing **only SHA-256 hashes** (`session_token_hash`, `reconnect_token_hash`), `reconnect_token_expires_at_ms`, `session_token_expires_at_ms`, `connected`, `last_seen_at_ms`, and `revoked_at_ms`.
6. `active_round`: Singleton (`id = 1`) holding `question_index`, `question_id`, `round_status` (`PENDING | ACTIVE | CLOSED`), `started_at_ms`, `deadline_at_ms`, `remaining_ms_on_pause`, and `round_version`.
7. `accepted_answers`: Persists accepted answers with `UNIQUE(participant_id, question_id)` and FKs to `participants` and `match_questions`.
8. `idempotency_records`: Deduplication cache keyed by `(scope, principal_id, idempotency_key)` with `payload_hash` enforcement for `HOST_COMMAND` and `ANSWER`.
9. `match_events`: Monotonically ordered `seq` audit log of match transitions and accepted answers.
10. `recovery_snapshots`: Periodic/transition JSON snapshots for recovery verification.
11. `archive_outbox`: Durable local outbox (`status`, `attempts`, frozen `archive_payload_json`, `archive_digest`, `last_error_code`, `next_retry_at_ms`, `publish_sync_status`, `publish_sync_attempts`, `publish_next_retry_at_ms`) populated inside the same SQLite transaction as `END_MATCH`.

## 3. Reusable Timing & Concurrency Primitives (`worker/src/engine/timing.ts`)

- Deadlines are computed solely from server time (`startedAtMs + timeLimitSec * 1000`). Client-supplied timestamps, scores, and deadlines are ignored.
- Late answers (`nowMs > deadlineAtMs + graceMs`) are rejected with `ANSWER_DEADLINE_PASSED`.
- Duplicate `player.answer` with the same `idempotencyKey` returns `duplicate: true` without re-scoring; a second submission with a different `idempotencyKey` for the same `(participantId, questionId)` is rejected by both SQLite check and `UNIQUE(participant_id, question_id)`.
- Phase 3 builds reusable timing and round primitives only; Competition/Custom Buildathon scoring rules are deferred to Phase 4.

## 4. Phase 2 DynamoDB Archive Integration

- Live gameplay and answer acceptance **never** call DynamoDB.
- When `END_MATCH` (or `RECOVER_MATCH -> END_MATCH`) transitions `match_state.status` to `COMPLETED`, `completeMatchInTx` freezes an immutable `ArchiveMatchInput` payload and inserts it into `archive_outbox` inside the same `transactionSync`, scheduling a Durable Object Alarm (`nowMs + 500`).
- `GameRoom.alarm()` calls `flushArchiveOutbox()`, delegating to Phase 2's `createWorkerDynamoContext(this.env)` and `ArchiveService.archiveMatch(payload)` with bounded retries (`maxArchiveAttempts`, transitioning to `PERMANENT_FAILURE` on permanent errors or exhausted retries without disrupting `COMPLETED` match state).
- When `PUBLISH_RESULTS` executes after `END_MATCH`: if `archive_outbox.status` is not yet `COMPLETED`, it updates the queued `archive_payload_json` directly; if already `COMPLETED`, it marks `publish_sync_status = 'PENDING'` and invokes `ArchiveService.publishResults(...)` asynchronously with bounded retries.

## 5. Wrangler Configuration & Local Commands

Configured in [worker/wrangler.toml](file:///home/rgukt/Desktop/NIMBUS/NIMBUS-workspace/worker/wrangler.toml):
- `compatibility_date = "2026-08-22"`, `compatibility_flags = ["nodejs_compat"]`
- Durable Objects: `GAME_COORDINATOR` (`GameCoordinator`), `GAME_ROOM` (`GameRoom`)
- SQLite Migration tag `v1`: `new_sqlite_classes = ["GameCoordinator", "GameRoom"]` defined for default (`dev`), `[env.staging]`, and `[env.production]`.
- Observability: `[observability] enabled = true`, `[observability.traces] enabled = true`, `head_sampling_rate = 0.1`
- Environment vars separated across default (`dev`), `[env.staging]`, and `[env.production]`; secrets never stored in `wrangler.toml`.

```bash
cd worker
npm run build             # Strict TypeScript build (Phase 2 + Phase 3)
npm run types             # Regenerate worker-configuration.d.ts via wrangler types
npm run test:jest         # Jest unit tests + Phase 2 archive & DynamoDB Local tests
npm run test:do           # Vitest + Miniflare Durable Object SQLite & WS Hibernation tests
npm test                  # Runs both Jest and Vitest suites
```
