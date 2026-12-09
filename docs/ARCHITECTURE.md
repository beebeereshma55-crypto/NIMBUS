# NIMBUS System Architecture

Status: Initial architecture baseline; implementation details must be validated during development and load testing.

## 1. Goals
- Run Tug of War for two teams of 1–5 players each.
- Run individual Live Quiz sessions for up to 500 concurrent participants.
- Provide QR/share-link joining without student accounts.
- Keep live game state authoritative, durable, and low-latency.
- Archive completed results and full answer history to the required AWS service.
- Minimize always-on infrastructure and operational cost.

## 2. Components

| Layer | Technology | Responsibility |
|---|---|---|
| Student/admin web app | React, Vite, TypeScript, Tailwind | Responsive UI and PWA |
| Static hosting | Cloudflare Pages | Frontend delivery |
| API | Cloudflare Workers | Routing, validation, admin auth, session bootstrap |
| Live match | GameRoom Durable Object + SQLite | Match state, timers, players, answers, scores, WebSockets |
| Question library | QuestionBank Durable Object + SQLite | Topics, question CRUD, imports, versioned sets |
| Archive | Amazon DynamoDB | Completed match snapshots and answer history |
| Browser tests | Playwright | End-to-end and multi-user simulations |

## 3. Live match authority
One GameRoom Durable Object is the source of truth for one match. It owns:
- Match lifecycle and settings snapshot.
- Participant/session records and connection status.
- Current question/round and server deadlines.
- Accepted answers and idempotency records.
- Scores, answer-time totals, team totals, and leaderboard version.
- Result publication state and archive outbox.

Use Durable Object SQLite transactions for state transitions. A player answer is accepted only after server validation and durable persistence. Only then acknowledge it and broadcast a compact state update.

Use WebSocket Hibernation for idle socket efficiency where supported. Reconstruct state from SQLite after object eviction/restart. Use alarms for deadline/grace/archive retry work rather than depending on a process-local timer surviving eviction.

## 4. Question library
QuestionBank stores reusable topics, questions, options, explanations, and draft question sets. A match receives an immutable snapshot of the selected question set and settings at creation time. Later edits to the library must not mutate an active or completed match.

Imports (JSON/CSV/XLSX) are staged: parse -> validate -> duplicate detection -> preview -> explicit confirmation -> transactional write. Invalid rows must be visible and correctable before import.

## 5. Game modes
### Competition Mode
The official Buildathon PDF rules are the locked baseline. Admin may inspect settings through an Edit Settings control. Settings that would change official rules must require switching to Custom Mode and clearly label the match as custom.

### Custom Mode
May enable configurable per-question or whole-quiz timer, manual navigation, review palette, answer changes, negative marking, randomized options, and configurable result reveal. These features must not leak into Competition Mode unless the official rules permit them.

## 6. Archive flow
The GameRoom writes a durable outbox event when a match completes or results are published, according to the publication policy. A Worker/Alarm retry process writes idempotently to DynamoDB. Store enough metadata to resume retries. DynamoDB failure must not block the live game or delete the DO's durable result. Retain archive state until confirmed.

The AWS project region currently verified by read-only CLI is ap-southeast-2. Keep region configurable; do not hardcode it in application source. Use Cloudflare Worker secrets/bindings for AWS credentials or a short-lived credential strategy approved for the deployment. Never expose AWS credentials to browsers.

## 7. Placement and latency
Use Cloudflare Durable Object location hints such as APAC only as best-effort placement guidance. Cloudflare does not guarantee Mumbai placement. Keep live gameplay on the GameRoom path; do not synchronously call DynamoDB for every answer. Measure latency from actual Indian student networks.

## 8. Failure and reconnect behavior
- Reconnect with a session token and exponential backoff plus jitter.
- Restore participant progress and current server state after reconnect.
- Quiz deadlines remain server-authoritative and do not extend because one client disconnects.
- Tug disconnection uses configurable grace timeout; preserve progress during grace.
- Host refresh restores the admin view from server state.
- Archive retries are idempotent and independent of live gameplay.
- Waiting-room timer expiry never starts the match automatically.

## 9. Deployment environments
- Local: Workers runtime/dev tools and local Durable Object SQLite; DynamoDB Local for archive integration tests.
- Preview: isolated Cloudflare preview resources and isolated AWS test table only after approval.
- Production: Cloudflare Pages/Workers and DynamoDB in the verified AWS project region.
- Separate dev/test/prod bindings, table names, and secrets. Never point tests at production by default.
