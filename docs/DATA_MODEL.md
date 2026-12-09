# NIMBUS Data Model

Status: PROVISIONAL DESIGN. No AWS table has been created. Validate access patterns and capacity/cost with the AWS Labs DynamoDB MCP tools before approving resources.

## 1. Data ownership

### Cloudflare Durable Object SQLite — operational/live data
- Question topics, questions, options, explanations, difficulty, time limit.
- Draft/versioned question sets.
- Match configuration snapshots.
- Waiting-room participants and session state.
- Live questions, shuffled per-player order, accepted answers.
- Current scores, answer-time totals, leaderboard version.
- Reconnect/grace state, audit events, result publication state.
- Archive outbox and retry metadata.

### DynamoDB — completed archive only
DynamoDB is not on the synchronous answer-submission path. It stores completed match snapshots and answer history for long-term retrieval.

## 2. Candidate archive entity model

Candidate table name: `nimbus-archive` (confirm naming and permissions before creation).

Candidate item families:
- Match metadata/result summary.
- Participant final result.
- Individual answer history item.
- Archive manifest/status.

Potential attributes:
- `matchId`, `gameType`, `mode`, `createdAt`, `completedAt`, `publishedAt`.
- `participantId`, `studentId` (only if retention is approved), `displayName`, `teamId`.
- `questionId`, `selectedOptionId`, `isCorrect`, `answerDurationMs`, `scoreMilli`.
- `schemaVersion`, `archiveStatus`, `idempotencyKey`.

Do not store phone/email unless a confirmed event requirement needs it. Avoid storing unnecessary personal data. Define retention and deletion policy before production.

## 3. Access patterns to validate
1. Get completed match summary by match ID.
2. List participants/results for one match.
3. Get full answer history for one participant in one match.
4. Retrieve a participant's past match history, if explicitly required and privacy-approved.
5. Check archive completion/retry status by match ID.
6. Idempotently upsert archived records without duplicate answers.

## 4. Partitioning and scale
Do not finalize a single-partition-key design without analysis. A single hot partition for all answers in a large match may concentrate writes. Ask the DynamoDB MCP data-modeling tool to compare:
- Match-keyed items with write sharding for answer records.
- Separate match summary and participant result records.
- Query fan-out and GSI costs for participant history.
- On-demand versus provisioned capacity for the actual event pattern.

The selected design must support 500 participants, expected question count, bursty end-of-question writes, pagination, and idempotent retries.

## 5. Scoring precision
Persist answer duration as integer milliseconds. Persist score as integer milli-points (or an explicitly documented integer unit); format decimals only in the UI. Never use floating-point arithmetic for authoritative scoring.

## 6. Required review before table creation
- Confirm account-assigned AWS region: currently CLI verified ap-southeast-2.
- Confirm exact allowed DynamoDB actions and table ARN scope.
- Validate all access patterns with sample data.
- Estimate read/write units and monthly cost.
- Review PII fields and retention.
- Confirm table key schema, GSIs, TTL (if any), encryption, backups, and point-in-time recovery.
- Obtain explicit approval before creating AWS resources.
