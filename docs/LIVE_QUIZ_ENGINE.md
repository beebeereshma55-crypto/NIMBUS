# NIMBUS Phase 4 — Live Quiz Engine

Status: **Implemented locally in `worker/src/engine/live-quiz-rules.ts` and `worker/src/durable-objects/game-room.ts`.**

## 1. Official Competition Mode Rules (`mode = "COMPETITION"`, `gameType = "LIVE_QUIZ"`)

- **Capacity**: Up to **500** individual participants (`OFFICIAL_LIVE_QUIZ_MAX_PLAYERS = 500`); 501st join is rejected with `409 MATCH_FULL`. Individual Live Quiz forbids `teamId`.
- **Simultaneous Delivery**: Host `START_MATCH` and `NEXT_QUESTION` deliver the same question (`question.delivered`) to all connected sockets simultaneously without `correctOptionId` or `explanation`.
- **Official Timers**: Host selects either **60 seconds** or **120 seconds** (`officialTimeLimitSec: 60 | 120`), enforced uniformly across all questions. `timeLimitSecOverride` on host commands is rejected (`400 INVALID_COMPETITION_RULES`).
- **Scoring & Ties**:
  - Correct answer: **`500` base points + remaining whole seconds** (`(500 + Math.floor(remainingMs / 1000)) * 1000` milli-points).
  - Incorrect or unanswered: **`0` points**.
  - Tie-break: lower `totalAnswerTimeMs` (active round time excluding paused intervals).
  - Shared rank: equal `(scoreMilli, totalAnswerTimeMs)` shares the exact same rank (`1, 2, 2, 4`).
- **Host-Controlled Advancement**: Timer expiry closes `active_round` (`round_status = 'CLOSED'`) and updates `unanswered_count` + post-question leaderboard; the room **never** auto-advances. Host explicitly calls `NEXT_QUESTION` (strictly sequential in Competition Mode; out-of-order jumps return `409 COMPETITION_NAVIGATION_FORBIDDEN`) or `END_MATCH`.
- **Reveal Policies**: Enforced identically across live snapshots, broadcasts, and DynamoDB archive DTOs:
  - `IMMEDIATE`: Correctness, score delta, and post-question leaderboard (capped at top 25 for players) visible immediately after round close / answer.
  - `SCORE_ONLY`: Scores & leaderboard hidden until `PUBLISH_RESULTS`; answer correctness (`isCorrect`, `explanation`, `correctOptionId`) remains hidden.
  - `AFTER_MATCH_END`: Automatically marks results published on `END_MATCH`.
  - `AFTER_ADMIN_PUBLISH`: Hides scores, counts, correctness, and leaderboard from players until explicit `PUBLISH_RESULTS`.
- **Rule Lock**: Competition Mode rejects any `customConfig`, negative marking, answer changes, custom navigation, whole-quiz timers, or non-500 `basePoints` with `400 INVALID_COMPETITION_RULES`.

## 2. Isolated Custom Mode (`mode = "CUSTOM"`)

Custom Mode options are nested under `config.customConfig` and strictly unreachable in Competition Mode:
- `negativeMarkingMilli` (`0..100_000`)
- `allowAnswerChange` (updates answer and score/count deltas atomically while round is active)
- `allowCustomNavigation` (allows host `questionIndex` jumps and `timeLimitSecOverride`)
- `wholeQuizTimerSec` (persisted via SQLite migration `v3`: `match_deadline_at_ms`, `match_remaining_ms_on_pause`)
- `maxParticipants`

## 3. Bounded Fan-Out (500-Player Architecture)

- `joinParticipant` & `player.ready` send full `lobby.snapshot` only to `HOST` sockets (`player.joined` remains compact per-player).
- `player.answer` coalesces updates exclusively to `HOST` sockets (`leaderboardCoalesceMs`) and **never** pushes full leaderboards to all players on every answer.
- Post-question leaderboard updates are pushed on round close / match end / publish (`HOST`: full leaderboard; `PLAYER`: capped at `25` entries when reveal policy permits).
- Archive writes remain completely asynchronous via SQLite `archive_outbox` + Durable Object Alarms (`ArchiveService`).
