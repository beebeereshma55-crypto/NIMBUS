# NIMBUS — Agent Development Rules

## Product
NIMBUS is a responsive, browser-based real-time multiplayer competition platform for the NIMBUS Buildathon 2.0 at RGUKT Ongole. It contains Tug of War (two teams, 1–5 players each) and Live Quiz (up to 500 individual participants).

## Non-negotiable architecture
- Frontend: React + Vite + TypeScript + Tailwind CSS; installable PWA.
- Hosting: Cloudflare Pages.
- API/realtime: Cloudflare Workers + native WebSockets.
- Live authority: one GameRoom Durable Object per match, using SQLite and WebSocket Hibernation where appropriate.
- Question library: QuestionBank Durable Object with SQLite.
- Permanent completed-match archive: Amazon DynamoDB in the AWS project-assigned region, currently verified as ap-southeast-2.
- Do not introduce EC2, Nginx, PM2, Redis, Supabase, Neon, or a second live-state database without explicit approval.
- Use Cloudflare location hints as best-effort only; never promise a specific Mumbai placement.

## Correctness and security
- The server is authoritative for timers, deadlines, answer validation, scores, team totals, ranking, and result publication.
- Persist an accepted answer before acknowledging it.
- Use idempotency keys/unique constraints to prevent duplicate scoring.
- Never trust client-supplied score, remaining time, correctness, or result totals.
- Keep AWS credentials and all secrets out of source control, frontend bundles, prompts, logs, and test fixtures.
- AWS archival is asynchronous and retryable. A failed archive must not erase the durable live result.
- Do not cache authenticated API responses or WebSocket/game state in the PWA service worker.
- Student join requires a name and exactly seven numeric digits for student ID. This validates format only; roster identity verification requires an authorized roster file.
- Students do not create accounts. Admin access is authenticated.

## Game rules
- Preserve the official Buildathon PDF rules in Competition Mode. Do not silently alter them.
- Competition Mode settings may be inspected with an Edit Settings control, but official-rule changes require switching to Custom Mode with a clear warning.
- Custom Mode may expose optional settings such as negative marking, navigation, whole-quiz timer, and configurable reveal behavior.
- Tug of War: two teams, 1–5 players each; each player answers every question in an independently shuffled order; correct answers add team points and move the rope; wrong answers score zero; highest team total wins; tie-break is lower aggregate answer time.
- Official Live Quiz: one question visible to all players at once; admin controls Next; time limit follows the official 60/120-second setting; correct answer earns 500 base points plus remaining whole seconds; wrong/unanswered earns zero; leaderboard updates after each question; tie-break is lower total answer time.
- Do not auto-submit answers on tab switch or visibility change. Detect/log visibility changes as best-effort integrity signals only.
- Waiting-room expiry is a reminder; it must never auto-start a match.

## Performance and UX
- Mobile-first student experience; polished desktop admin/projector experience.
- Keep heavy 3D effects off the answer interaction path. Provide reduced-motion and sound controls and a mobile quality fallback.
- Never promise zero latency. Measure p50/p95/p99 and test real device/network conditions.
- Coalesce/batch admin leaderboard broadcasts rather than broadcasting full state on every event.

## Engineering workflow
- Work in small stages and inspect existing files before editing.
- Prefer TypeScript strict mode, schema validation at boundaries, and explicit domain types.
- Add unit, integration, and end-to-end tests alongside features.
- Use fake data only in test environments; never use real student data in fixtures.
- Do not create AWS resources until the data model, access patterns, permissions, and cost estimate are reviewed and explicitly approved.
- Do not run destructive commands or delete user data.
- After each stage: run lint, typecheck, tests, report changed files, commands run, and unresolved risks.
