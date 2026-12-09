# NIMBUS WebSocket Protocol (`v1.0`)

Status: **Implemented in `worker/src/protocol/ws-protocol.ts` and enforced by `GameRoom` Durable Object (`worker/src/durable-objects/game-room.ts`).**

## 1. Transport & Connection Endpoints

- **Upgrade Endpoint**: `GET /api/matches/:matchId/ws` (`Upgrade: websocket`)
- **Strict Origin Validation**: Requests carrying an `Origin` header must match the comma-separated `ALLOWED_ORIGINS` list (non-empty in staging/production; defaults to local dev localhost origins when `ALLOWED_ORIGINS` is unset). Disallowed origins receive HTTP `403 ORIGIN_NOT_ALLOWED`.
- **No Query-Parameter Bearer Tokens**: Passing `?sessionToken=...` or `?reconnectToken=...` in the WebSocket URL is strictly rejected with HTTP `400 QUERY_TOKEN_FORBIDDEN`.
- **Post-Connect Authentication (`auth.hello`)**: Upgraded sockets start with connection tag `conn:<connectionId>` and `authDeadlineMs` (`unauthHandshakeTimeoutMs`, default `10,000 ms`). Unauthenticated sockets reject all non-`ping`/`auth.hello` messages with `UNAUTHORIZED` and are closed with `error` (`AUTH_TIMEOUT`) and code `4008` if `auth.hello` is not completed before the deadline.
- **Per-Message Session Validation**: Every authenticated message re-verifies `session_token_expires_at_ms` and `revoked_at_ms` in SQLite.
- **Frame Size & Rate Limits**:
  - Maximum inbound message payload: **`16,384` bytes (`16 KB`)**. Oversized messages receive `error` (`MESSAGE_TOO_LARGE`) and close with WebSocket code `1009`.
  - Unauthenticated connections are rate-limited independently by `unauth:<connectionId>`; authenticated sessions by session ID (`40` messages / `5,000 ms` per isolate wake cycle), returning `error` (`RATE_LIMITED`, `retryable: true`). Note: in-memory `WindowRateLimiter` resets on DO hibernation/eviction.

## 2. Common Message Envelope

Every inbound and outbound message is validated with Zod (`ClientWsMessageSchema` / `ServerWsMessageSchema`) and carries:
- `protocolVersion`: `"1.0"`
- `messageId`: collision-safe ID (`^[a-zA-Z0-9_-]{4,64}$`)
- `matchId`: target match ID (`^[a-zA-Z0-9_-]{4,64}$`) — enforced against the room's `match_state.match_id` (`MATCH_ISOLATION_VIOLATION` if mismatched)
- `type`: discriminated message type
- `eventSeq` *(server state-carrying messages)*: strictly monotonic SQLite-persisted sequence number

## 3. Client -> Server Messages

| `type` | Allowed Role | Payload Fields | Behavior & Guarantees |
|---|---|---|---|
| `auth.hello` | Unauthenticated | `sessionToken?`, `reconnectToken?` | Validates token SHA-256 hash, expiry, and revocation against `sessions`; rotates `reconnect_token_hash` atomically in SQLite; sets `connected = 1`; updates attachment; replies with `auth.validated` (carrying the matching `reconnectToken`) + `reconnect.snapshot`. |
| `player.ready` | `PLAYER` | `ready: boolean` | Updates `participants.ready` in SQLite and broadcasts `lobby.snapshot`. |
| `player.answer` | `PLAYER` | `questionId`, `selectedOptionId`, `idempotencyKey` | Validates `IN_PROGRESS`, active question, server deadline, and valid option; atomically persists in `accepted_answers` (`UNIQUE(participant_id, question_id)`) before replying `answer.accepted` or `answer.rejected`. |
| `player.visibility` | `PLAYER` | `state: "HIDDEN" \| "VISIBLE"` | Best-effort logging only (`visibility_change_count += 1` when `HIDDEN`). **Never** auto-submits answers. |
| `host.command` | `HOST` | `commandId`, `command`, `expectedEventSeq?`, `questionIndex?`, `timeLimitSecOverride?`, `recoveryAction?`, `reason?`, `resultRevealPolicy?` | Idempotent by `(adminId, commandId)`, validates `expectedEventSeq`, executes lifecycle transition atomically in SQLite, schedules DO Alarm, and broadcasts updates. |
| `ping` | Any | `clientSentAtMs?` | Returns `pong` with `serverNowMs`. |

## 4. Server -> Client Messages

| `type` | Trigger | Privacy & Projection Rules |
|---|---|---|
| `connection.ack` | Pre-authenticated WS upgrade | Confirms `sessionId`, `role`, `principalId`, `eventSeq`, `serverNowMs`. |
| `auth.validated` | `auth.hello` success | Issues/confirms `reconnectToken` and `reconnectTokenExpiresAtMs`. |
| `lobby.snapshot` | Join / `player.ready` | Lists public `participants` (`participantId`, `displayName`, `teamId`, policy-gated scores/counts, reconciled `connected`). When `resultRevealPolicy === "AFTER_ADMIN_PUBLISH"` and `resultsPublished === false`, score/count fields are `null` for `PLAYER` recipients. |
| `player.joined` | Student registers in `LOBBY` | Public participant summary only (policy-gated scores, no `studentId`). |
| `player.disconnected` | Socket close/error when no sibling socket remains | Broadcasts `participantId` and `disconnectedAtMs`. |
| `match.state` | Host lifecycle transition / alarm interruption | Broadcasts `status`, `currentQuestionIndex`, `interruptedReason`, `resultsPublished`, `eventSeq`, `serverNowMs`. |
| `question.delivered` | `START_MATCH` / `NEXT_QUESTION` | Broadcasts question prompt, options, `timeLimitSec`, `startedAtMs`, `deadlineAtMs`, `serverNowMs`. **Never** includes `correctOptionId` or `explanation`. |
| `answer.accepted` | Answer committed in SQLite | Unicast to submitting participant. Includes `duplicate`, `acceptedAtMs`, `answerDurationMs`. `isCorrect` and `scoreDeltaMilli` included **only** if `resultRevealPolicy === "IMMEDIATE"`. |
| `answer.rejected` | Late / duplicate / invalid option / inactive round | Unicast with machine-readable `reasonCode` (`ANSWER_DEADLINE_PASSED`, `ANSWER_ALREADY_ACCEPTED`, `QUESTION_NOT_ACTIVE`, `INVALID_OPTION`). |
| `timer.sync` | Pause / Resume / Recover / Deadline Alarm | Authoritative `roundStatus`, `deadlineAtMs`, `remainingMs`, `serverNowMs`. |
| `leaderboard.updated` | Coalesced window / `CLOSE_QUESTION` / `PAUSE_MATCH` / `END_MATCH` / `PUBLISH_RESULTS` | Coalesced updates (never per-answer full broadcast). `HOST` sockets always receive the full leaderboard; `PLAYER` sockets receive `leaderboard.updated` (capped at top 25) **only** when `resultRevealPolicy` permits reveal (`IMMEDIATE`, `AFTER_QUESTION_CLOSE` when round/match closed, or `resultsPublished === true`). |
| `reconnect.snapshot` | `auth.hello` / `POST /reconnect` | Complete authoritative restoration: `matchStatus`, `currentQuestion`, `activeRound`, policy-gated `myParticipant`, policy-gated `myAcceptedAnswerForActiveRound`, policy-gated `leaderboard`, `eventSeq`, `serverNowMs`. |
| `error` | Validation / auth / isolation / rate-limit failure | Machine-readable `code`, `message`, `retryable`, `correlationMessageId?`. |
| `pong` | `ping` | Echoes `clientSentAtMs?` and `serverNowMs`. |
