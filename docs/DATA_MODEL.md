# NIMBUS Data Model — Final Candidate Design (Phase 1)

Status: **FINAL CANDIDATE DESIGN (Validated on DynamoDB Local v3.3.2 via `tests/dynamodb/` with fake data only; awaiting explicit approval before any AWS resource creation or application implementation).**

---

## 1. Selected Architecture & Data Ownership

NIMBUS uses a **Cloudflare-first** architecture with **Amazon DynamoDB (`ap-southeast-2`)** strictly for completed match archives:

| Layer | Technology | Data Ownership |
|---|---|---|
| Frontend | React + Vite + TypeScript + Tailwind PWA (Cloudflare Pages) | Ephemeral UI state only; PWA caches static shell only, never private APIs or game state |
| API & Auth | Cloudflare Worker | Request validation, admin auth, match-scoped student token checks, privacy/result-reveal DTO projection |
| Live Match Authority | `GameRoom` Durable Object + SQLite + WebSocket Hibernation | Active match config snapshot, waiting room, 7-digit student ID match-scoped deduplication, live deadlines, accepted answers, scores (milli-points), answer times (ms), leaderboard state, and durable archive outbox |
| Question Library | `QuestionBank` Durable Object + SQLite | Topics, questions, options, explanations, difficulty, time limits, draft/versioned sets, staged import previews |
| Completed Match Archive | Amazon DynamoDB (`ap-southeast-2`) | Immutable completed match summaries, Tug of War team outcomes, chunked question snapshots, match-scoped participant summaries, and chunked answer history |

DynamoDB is **never** on the synchronous live answer-submission path.

---

## 2. Design Principles & Phase 1 Refinements

1. **Three-table Option A preserved**: `nimbus-matches`, `nimbus-participants`, and `nimbus-answers` cleanly separate match/snapshot lifecycles, ranked leaderboard queries, and write-sharded answer bundles.
2. **No cross-match participant history in v1**: Students do not create mandatory accounts, so there is no global `studentId` GSI or cross-match history query in the first release.
3. **Match-scoped participant IDs**: Join validates 7-digit numeric `studentId` (`^\d{7}$`) and prevents duplicates *within a single match* inside `GameRoom` SQLite, then issues a match-scoped `participantId` (`^[a-zA-Z0-9_-]{4,64}$`, no `#` delimiter). `studentId` is omitted from leaderboard GSIs and cross-student APIs.
4. **Collision-safe & deterministic chunk identifiers**:
   - All IDs entering composite keys (`matchId`, `participantId`) must match `^[a-zA-Z0-9_-]{4,64}$` so the `#` separator in `matchId#participantId` can never collide.
   - Question snapshots use 6-digit zero-padded sort keys (`SNAPSHOT#000000`, `SNAPSHOT#000001`, ...), canonically ordered by `(orderIndex ASC, questionId ASC)`.
   - Answer bundles use 6-digit zero-padded sort keys (`CHUNK#000000`, `CHUNK#000001`, ...), canonically ordered by `(questionOrder ASC, questionId ASC)` and capped at `<= 200` answers and `<= 256 KB` canonical JSON UTF-8 payload (`< 400 KB` DynamoDB item limit).
   - Each chunk carries a SHA-256 `chunkDigest` and `SUMMARY` carries `archiveDigest` so retries always produce identical chunk splits and keys with zero orphan chunks.
5. **Tug of War immutable outcome**: `SUMMARY` records a structured `tugOfWarOutcome` containing team totals, team aggregate answer time, `winnerTeamId` (`"A"` | `"B"` | `"TIE"`), and official `tieBreakOutcome` (`"HIGHER_SCORE"` | `"LOWER_AGGREGATE_TIME"` | `"EXACT_TIE"`).
6. **Write concentration mitigation & monitoring (`nimbus-participants` + `LeaderboardByScore`)**:
   - In a 500-participant match, `nimbus-participants` (`PK = matchId`) and `LeaderboardByScore` (`HASH = matchId`) concentrate all `500` participant writes (`~500 WRUs` base + `~500 WRUs` GSI = `~1,000 WRUs` total) onto a single partition key (`matchId`), near DynamoDB's `1,000 WCU/sec` single-partition ceiling if blasted simultaneously.
   - **Mitigation**: Use **controlled concurrency** for `nimbus-participants` (`max_concurrency = 2–4` batches of `<= 25` items, or paced ~50–100 ms per wave -> `~250–500 WRU/sec`, completing 500 writes in `~1–2 s` safely below `1,000 WCU/sec`). `nimbus-answers` (`PK = matchId#participantId`) distributes writes across 500 distinct partitions and may safely use higher concurrency.
   - **Production Monitoring**: Alert on CloudWatch `WriteThrottleEvents`, `ThrottledRequests`, `ConsumedWriteCapacityUnits` on both `nimbus-participants` and `LeaderboardByScore`, plus Worker/DO archive retry count and archive completion latency (`p50`/`p95`/`p99`).
7. **Fenced archive manifest protocol**:
   - `BatchWriteItem` has **no `ConditionExpression` support**.
   - Safety against concurrent archive workers and stale retry attempts is enforced by:
     1. **Conditional Claim & Lease**: Initial `PutItem` (`attribute_not_exists(matchId)`) or `UpdateItem` (`archiveStatus <> :completed AND archiveAttempt = :prevAtt AND archiveDigest = :digest AND (archiveStatus <> :inprog OR archiveLeaseExpiresAt < :nowMs)`) assigns monotonic `archiveAttempt`, `archiveWorkerId`, and `archiveLeaseExpiresAt`. Active leases block concurrent steals; `COMPLETED` rejects all re-claims.
     2. **Deterministic Immutable Payloads**: Retries write byte-identical items from frozen `GameRoom` SQLite state (no retry-time timestamps inside `BatchWriteItem` payloads).
     3. **Fenced Finalization**: Final `UpdateItem` requires `archiveStatus = :inprog AND archiveAttempt = :att AND archiveWorkerId = :wid`, rejecting any stale worker that wakes up after lease expiry.
     4. **`UnprocessedItems` Backoff**: Retries only `UnprocessedItems` and transient throttling errors with exponential backoff + jitter.
8. **Shared-rank semantics independent of `participantId`**: Official leaderboard ranking is determined solely by `(scoreMilli DESC, totalAnswerTimeMs ASC)`. Equal `(scoreMilli, totalAnswerTimeMs)` pairs share the exact same rank (`1, 2, 2, 4`). `participantId` is in `LeaderboardByScore` strictly for deterministic `ExclusiveStartKey` pagination and never alters rank.
9. **Privacy & result-reveal enforcement**: Students never access DynamoDB directly. The Cloudflare Worker strips `correctOptionId`, `explanation`, `isCorrect`, and (when hidden) `scoreDeltaMilli` until `resultsPublished` and `resultRevealPolicy` permit reveal.

---

## 3. Scoring Precision & Data Minimization

- Persist durations in integer milliseconds (`totalAnswerTimeMs`, `answerDurationMs`).
- Persist scores in integer milli-points (`scoreMilli`, `scoreDeltaMilli`); format decimals only in the UI.
- Never store phone numbers, emails, or passwords for students. Store 7-digit `studentId` only if approved by retention policy, and never project it into `LeaderboardByScore`.

---

## 4. Three-Table Schema (Option A)

Environment-prefixed table names (`${ENV}-nimbus-matches`, `${ENV}-nimbus-participants`, `${ENV}-nimbus-answers`, bound via Worker environment config) with `BillingMode = PAY_PER_REQUEST` (On-Demand) and AWS-owned encryption at rest.

### 4.1 `nimbus-matches`
- **Base Key**: `matchId` (`S`, `HASH`), `recordType` (`S`, `RANGE`)
- **Sort Key Taxonomy**:
  - `"SUMMARY"`: Match metadata, `title`, `gameType` (`LIVE_QUIZ` | `TUG_OF_WAR`), `mode` (`COMPETITION` | `CUSTOM`), `tugOfWarOutcome` (for Tug of War: `{ teams: { A, B }, winnerTeamId, tieBreakOutcome, ropeFinalPosition }`), `resultRevealPolicy`, `resultsPublished`, `resultsPublishedAt`, `publishedVersion`, `questionCount`, `snapshotChunkCount`, `participantCount`, `answerBundleCount`, `archiveDigest`, `archiveStatus` (`IN_PROGRESS` | `RETRY_PENDING` | `COMPLETED`), `archiveAttempt`, `archiveWorkerId`, `archiveLeaseExpiresAt`, `createdByAdminId`, `createdAt`, `completedAt`, `archivedAt`, and `archiveScope` (`"MATCH_SUMMARY"` — present **only** on `SUMMARY` items).
  - `"SNAPSHOT#000000"`, `"SNAPSHOT#000001"`, ...: `chunkIndex`, `totalChunks`, `questionStartIndex`, `questionEndIndex`, `chunkDigest`, `questions` (`<= 256 KB` payload). Omits `archiveScope` and `completedAt`.
- **Sparse Multi-Attribute GSI `MatchesByCompletedAt`**:
  - **KeySchema**: `archiveScope` (`S`, `HASH`), `completedAt` (`S`, `RANGE`), `matchId` (`S`, `RANGE`)
  - **Projection**: `INCLUDE` (`title`, `gameType`, `mode`, `archiveStatus`, `resultsPublished`, `resultRevealPolicy`, `participantCount`, `questionCount`, `winnerTeamId`, `tugOfWarOutcome`, `createdByAdminId`)

### 4.2 `nimbus-participants`
- **Base Key**: `matchId` (`S`, `HASH`), `participantId` (`S`, `RANGE`)
- **Attributes**: `matchId`, `participantId`, `displayName`, `studentId` (optional/policy-governed), `teamId` (`"A"` | `"B"` for Tug of War), `scoreMilli` (`N`), `negScoreMilli` (`N`, `-scoreMilli`), `totalAnswerTimeMs` (`N`), `correctCount`, `wrongCount`, `unansweredCount`, `answerBundleCount`, `visibilityChangeCount`, `joinedAt`, `finishedAt`, `matchCompletedAt`.
- **Multi-Attribute GSI `LeaderboardByScore`**:
  - **KeySchema**: `matchId` (`S`, `HASH`), `negScoreMilli` (`N`, `RANGE`), `totalAnswerTimeMs` (`N`, `RANGE`), `participantId` (`S`, `RANGE`)
  - **Query Direction**: `ScanIndexForward = true`
  - **Projection**: `INCLUDE` (`displayName`, `teamId`, `scoreMilli`, `correctCount`, `wrongCount`, `unansweredCount`, `answerBundleCount`). `studentId` and `visibilityChangeCount` are **excluded**.

### 4.3 `nimbus-answers`
- **Base Key**: `matchParticipantKey` (`S`, `HASH`, `"${matchId}#${participantId}"`), `chunkKey` (`S`, `RANGE`, `"CHUNK#000000"`, ...)
- **Attributes**: `matchId`, `participantId`, `chunkIndex` (`N`), `totalChunks` (`N`), `answerCount` (`N`), `payloadBytes` (`N`), `chunkDigest` (`S`), `matchCompletedAt` (`S`), `answers` (`L` of `M`).
- **GSIs**: None.

---

## 5. Multi-Attribute GSI SDK / IaC Support

- **AWS DynamoDB**: Up to 4 `HASH` + 4 `RANGE` attributes per GSI (`KeySchema`); base tables remain 1 `HASH` + 0–1 `RANGE`.
- **CloudFormation (`AWS::DynamoDB::Table`)**: Native `GlobalSecondaryIndexes[].KeySchema`.
- **AWS CDK (`aws-cdk-lib`)**: Supported in `v2.226.0+`.
- **Terraform (`hashicorp/aws`)**: Supported in `v6.29.0+` (`key_schema` blocks inside `global_secondary_index`).
- **AWS SDK for JS v3 (`@aws-sdk/client-dynamodb`)**: Supported in current v3 releases compatible with Cloudflare Workers.
- **DynamoDB Local**: Verified on `DynamoDBLocal.jar` `v3.3.2` in `tests/dynamodb/`.

---

## 6. Access Pattern Mapping (AP1–AP10)

| AP | Description | Table / Index | Operation | Implementation & Safety Notes |
|---|---|---|---|---|
| **AP1** | Claim & finalize archive manifest | `nimbus-matches` | `PutItem` / `UpdateItem` | Lease + monotonic `archiveAttempt` + `archiveDigest` fencing |
| **AP2** | Write immutable question snapshot chunks | `nimbus-matches` | `BatchWriteItem` | `SNAPSHOT#000000`..., `<= 256 KB`/item, `UnprocessedItems` retry |
| **AP3** | Archive participant summaries (up to 500) | `nimbus-participants` | `BatchWriteItem` | Controlled concurrency (`2–4` batches), `UnprocessedItems` retry |
| **AP4** | Archive chunked answer bundles (500+) | `nimbus-answers` | `BatchWriteItem` | Partition-sharded `matchId#participantId`, `<= 200` answers & `<= 256 KB`/item |
| **AP5** | Get match summary, Tug outcome & reveal status | `nimbus-matches` | `GetItem` | `(matchId, "SUMMARY")` |
| **AP6** | Get paginated leaderboard (shared rank) | `nimbus-participants` / `LeaderboardByScore` | `Query` | `ScanIndexForward = true`, `Limit = 50`, rank independent of `participantId` |
| **AP7** | List recent completed matches (Admin) | `nimbus-matches` / `MatchesByCompletedAt` | `Query` | Sparse GSI, `ScanIndexForward = false`, paginated |
| **AP8** | Get snapshot + full participant answer history | `nimbus-matches` + `nimbus-participants` + `nimbus-answers` | `Query` + `GetItem` + `Query` | Reassembles multi-chunk items; Worker enforces `resultRevealPolicy` |
| **AP9** | Publish match results | `nimbus-matches` | `UpdateItem` | Conditional `publishedVersion < :newVersion` |
| **AP10** | Admin full-match answer export / audit | `nimbus-participants` -> `nimbus-answers` | `Query` -> `BatchGetItem` | 100-key batches; avoids GSI on `nimbus-answers` |

---

## 7. Sydney (`ap-southeast-2`) Cost Audit

All figures use **Asia Pacific (Sydney) (`ap-southeast-2`)**, DynamoDB Standard Table Class, **On-Demand Capacity Mode**.

### 7.1 Unit Rate & Eligibility Breakdown

| Cost Dimension | `ap-southeast-2` Rate / Rule | Free Tier Eligibility | Notes |
|---|---|---|---|
| **On-Demand Writes** | `$0.7125` per `1,000,000` WRUs (`1 KB`/WRU) | **Not eligible** (`25 WCU` free tier applies to Provisioned mode only) | Billed from WRU #1; GSI projections add `1 WRU`/`1 KB` |
| **On-Demand Reads** | `$0.1425` per `1,000,000` RRUs (`0.5 RRU` per `4 KB` eventually consistent) | **Not eligible** (`25 RCU` free tier applies to Provisioned mode only) | Billed from RRU #1 |
| **Standard Storage** | `$0.285` per GB-month (tables + GSIs + ~100 B/item index overhead) | **Eligible** (`25 GB/month` global Standard storage allowance across account) | If account already uses `25 GB`, gross rate `$0.285/GB-mo` applies |
| **Backups (PITR / On-Demand)** | Separate per-GB-month charges (`~$0.228–$0.285/GB-mo` PITR; `~$0.114–$0.1425/GB-mo` on-demand snapshot) | Excluded from `25 GB` table storage free tier | Optional/recommended for prod; excluded from base request/storage line |
| **Data Transfer** | Inbound: `$0.00/GB`. Outbound to Internet (`ap-southeast-2` -> Workers): `$0.114/GB` (first 10 TB tier) | **Eligible** (`100 GB/month` global AWS Data Transfer Out to Internet free tier) | Matches transfer `< 3 GB/mo`, within `100 GB` free tier (`$0.00`); gross overage shown below |
| **AWS Credits** | Promotional/event credits (if present on account) | Account-specific, time-limited | Excluded from baseline cost table; must not be relied on as permanent |

### 7.2 Separated Monthly Cost Scenarios (`ap-southeast-2`)

Reference per-match units (500p Live Quiz: `45 KB` snapshot, `500 × 600 B` participants, `400 B` GSI projection, `500 × 8 KB` answer bundles, 500 post-match reviews @ `13 RRU/viewer` + `20` admin RRUs): `5,051` WRUs, `6,520` RRUs, `4.44 MB` storage, `~15 MB` egress.

| Scenario | On-Demand Request Cost (WRU + RRU) | Gross Storage Cost (at 12 Mo) | Storage Cost After 25 GB Free Tier | Data Transfer Out (Gross without 100 GB Free Tier / Net) | Optional PITR Backup (at 12 Mo, ~`$0.285/GB-mo` upper bound) | Total Baseline Monthly (Requests + Net Storage + Net Transfer) | Total Unsubsidized Monthly (Zero Free Tier, Zero Credits, + PITR) |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Single 500p Match** | `$0.0045` | `$0.0012/mo` | `$0.00` | `$0.0017` / `$0.00` | `$0.0012/mo` | **`$0.0045`** | `$0.0086` |
| **Realistic Month** (50 matches: 10× 500p + 40× 20p, `0.576 GB` @ 12 mo) | `$0.0510` | `$0.1642` | `$0.00` | `$0.05` / `$0.00` | `$0.1642` | **`$0.0510`** | `$0.429` |
| **High-Scale Season** (200 matches/mo: 40× 500p + 160× 50p, `2.68 GB` @ 12 mo) | `$0.2398` | `$0.7639` | `$0.00` | `$0.25` / `$0.00` | `$0.7639` | **`$0.2398`** | `$2.018` |

---

## 8. Validation Harness & Scope Disclaimer

Automated tests and reproducible fake-data fixtures live in [tests/dynamodb/](file:///home/rgukt/Desktop/NIMBUS/NIMBUS-workspace/tests/dynamodb/README.md):
- [test_schema_and_archive.py](file:///home/rgukt/Desktop/NIMBUS/NIMBUS-workspace/tests/dynamodb/test_schema_and_archive.py) — 7 automated `unittest` cases covering schema/GSI creation, collision-safe deterministic chunks, 500-participant/500-answer batch writes, `UnprocessedItems` + throttle retries, concurrent/stale archive manifest fencing, Tug of War outcome tie-breaks, shared-rank independence from `participantId`, AP7/AP8/AP10 large chunking & export, and `resultRevealPolicy` privacy stripping.

> **Important**: DynamoDB Local validation verifies schema, key conditions, GSI pagination, and retry state machines only. It is **not** equivalent to AWS production load testing (no distributed partition splitting, network latency to `ap-southeast-2`, or real `1,000 WCU/sec` partition throttling).

---

## 9. Remaining Decisions Before Resource Creation / Implementation

1. **`studentId` archival retention policy**: Confirm retaining vs redacting/hashing 7-digit `studentId` on `nimbus-participants` after match completion, and confirm TTL vs indefinite retention.
2. **Production PITR & deletion protection**: Confirm enabling PITR and `DeletionProtectionEnabled` on production tables.
3. **IAM least-privilege scope & Worker secret strategy**: Confirm table-ARN-scoped IAM policy (`GetItem`, `PutItem`, `UpdateItem`, `BatchWriteItem`, `BatchGetItem`, `Query` — no `Scan`, no `DeleteTable`) and Cloudflare Worker secret delivery.
4. **IaC tool selection**: Confirm AWS CDK (`v2.226.0+`), Terraform (`hashicorp/aws v6.29.0+`), or CloudFormation before provisioning or implementation.
