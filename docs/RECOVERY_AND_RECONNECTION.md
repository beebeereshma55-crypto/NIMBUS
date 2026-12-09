# NIMBUS Reconnection, Hibernation & Recovery Guide

Status: **Implemented and verified in Miniflare (`worker/test-do/game-room.do.test.ts`).**

## 1. WebSocket Hibernation & Eviction Recovery

`GameRoom` uses Cloudflare's native WebSocket Hibernation API (`this.ctx.acceptWebSocket(server, tags)`):
- Connection metadata (`connectionId`, `authDeadlineMs`, `sessionId`, `role`, `principalId`, `matchId`, `authenticated`, `connectedAtMs`) is persisted on the socket via `ws.serializeAttachment(...)` (no secret tokens are stored in attachments).
- No critical game state, participant score, active round deadline, or session validity is kept exclusively in JavaScript memory.
- On wake-up (`webSocketMessage`, `webSocketClose`, `webSocketError`, or `alarm`):
  1. Constructor runs `ctx.blockConcurrencyWhile` to ensure `GAME_ROOM_MIGRATIONS` (`v1` and `v2`) are applied.
  2. `webSocketMessage` deserializes the socket attachment, enforces `authDeadlineMs` (`AUTH_TIMEOUT` / `4008`), re-verifies the session row in SQLite `sessions` (`revoked_at_ms IS NULL` and `session_token_expires_at_ms > nowMs`), and executes all state mutations against SQLite.
  3. `this.ctx.getWebSockets()` enumerates active/hibernated sockets for broadcasts, disconnect checks, and `reconcileAndGetConnectedPlayers()` presence healing.

## 2. Student & Host Reconnection Flows

### Student Network Drop / Browser Refresh / Network Switch
1. On initial join (`POST /api/matches/:matchId/join`), the student receives a 256-bit `sessionToken` and a time-bounded `reconnectToken` (default TTL: 15 minutes; only SHA-256 hashes are stored in `sessions`).
2. When the socket drops, `webSocketClose` sets `sessions.connected = 0` (if no sibling socket for that session remains) and broadcasts `player.disconnected`.
3. On reconnect or refresh, the client calls `POST /api/matches/:matchId/reconnect` with `{ reconnectToken }` or opens `GET /api/matches/:matchId/ws` (without URL query tokens, which are rejected with `400 QUERY_TOKEN_FORBIDDEN`) and authenticates via `auth.hello` (`sessionToken` or `reconnectToken`).
4. `GameRoom.reconnectWithToken` (and `auth.hello`) validates the token hash, expiry, and revocation status, extends the reconnect window, rotates `reconnect_token_hash` atomically in SQLite (returning the matching `reconnectToken`), issues a fresh `sessionToken` on HTTP reconnect, and returns `reconnect.snapshot` containing:
   - `matchStatus`, `interruptedReason`, `eventSeq`, `resultsPublished`
   - `currentQuestion` (never including `correctOptionId` or `explanation`)
   - `activeRound` (`roundStatus`, `deadlineAtMs`, `remainingMs`, `serverNowMs`)
   - `myParticipant` (`scoreMilli`, `totalAnswerTimeMs`, and counts are `null` for `PLAYER` when `resultRevealPolicy === 'AFTER_ADMIN_PUBLISH'` and `resultsPublished === false`)
   - `myAcceptedAnswerForActiveRound` (respecting `resultRevealPolicy`)
   - `leaderboard` (empty `[]` for `PLAYER` until revealable; shared-rank sorted and excluding `studentId`)

### Duplicate Reconnect Requests
- Simultaneous or retried `POST /api/matches/:matchId/reconnect` requests using the same valid `reconnectToken` are idempotent while the token is unexpired, preventing flaky mobile retries from invalidating an in-flight reconnect.

### Host Browser Refresh / Network Drop
- Authorized admins can call `POST /api/matches/:matchId/host-session` (or reuse their host `reconnectToken`) at any time to obtain a fresh `HOST` WebSocket session without interrupting an active round or resetting `active_round` deadlines.

## 3. Interrupted Match Detection & Host Recovery

- **Never silently restart an active round**: If a match experiences an abnormal outage (for example, `alarm()` wakes more than `staleInterruptionThresholdMs` past `deadline_at_ms`), `GameRoom` transitions `match_state.status` to `'INTERRUPTED'` (`interrupted_reason = 'MISSED_DEADLINE_RECOVERY_REQUIRED'`), preserves `remaining_ms_on_pause`, clears `deadline_at_ms`, writes a `recovery_snapshots` row, and broadcasts `match.state`.
- Hosts may also explicitly pause into `'INTERRUPTED'` via `INTERRUPT_MATCH`.
- While `INTERRUPTED`, `submitAnswer` rejects incoming answers (`QUESTION_NOT_ACTIVE`), and `GameCoordinator` keeps the global active-match lock engaged.
- Recovery requires an explicit `RECOVER_MATCH` command from an authorized admin/host:
  - `RESUME_ROUND`: Restores `IN_PROGRESS` and schedules a fresh server deadline from `remaining_ms_on_pause` (or `timeLimitSecOverride`).
  - `CLOSE_ROUND_AND_CONTINUE`: Marks the interrupted round `CLOSED` and sets `IN_PROGRESS` so the host can issue `NEXT_QUESTION`.
  - `END_MATCH`: Finalizes the match as `COMPLETED` and atomically enqueues the frozen `archive_outbox` record.

## 4. Zero-Lost-Accepted-Answer Guarantee

- `submitAnswer` persists the row in `accepted_answers`, updates `participants`, increments `event_seq`, and writes `idempotency_records` inside a single synchronous `this.ctx.storage.transactionSync(...)` **before** sending `answer.accepted`.
- Any mid-transaction error rolls back SQLite cleanly so partial state is never acknowledged.

## 5. Cloudflare Behaviors Requiring Deployed Environment Verification

Local Miniflare (`workerd`) tests verify SQLite transactions, WebSocket Hibernation eviction (`evictDurableObject`), and Alarm callbacks (`runDurableObjectAlarm`), **but cannot validate**:
1. Real Cloudflare edge-to-client WebSocket RTT and mobile carrier reconnection behavior from Indian campus networks (RGUKT Ongole).
2. True Cloudflare production Durable Object memory eviction timing and multi-minute idle hibernation billing/latency characteristics.
3. Simultaneous 500-participant WebSocket fan-out CPU limits and `GameRoom` location hints (`locationHint: 'apac'`).
4. End-to-end Worker-to-DynamoDB (`ap-southeast-2`) archive flush latency using real Cloudflare Worker secrets (`wrangler secret put`).
