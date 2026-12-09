# NIMBUS Test Plan

Status: Baseline plan. No tests are claimed to have run yet.

## 1. Unit tests
- Competition Mode settings match the official rules.
- Custom Mode-only settings cannot alter Competition Mode.
- Student ID format is exactly seven numeric digits.
- Question validation, option validation, import duplicate detection.
- Score calculation using integer milliseconds/milli-points.
- Tie-break ordering by total score then lower aggregate answer time.
- Idempotent answer and admin command handling.
- Timer pause/resume/deadline calculations.

## 2. Integration tests
- Durable Object SQLite transactions and recovery.
- Accepted answer persists before acknowledgement.
- Duplicate answer does not score twice.
- Question set snapshot is immutable after match creation.
- Reconnect restores participant state and progress.
- Tug grace timeout preserves score/progress.
- Quiz deadline remains server-authoritative through disconnect.
- Archive outbox retries after simulated DynamoDB failure.
- DynamoDB writes are idempotent and paginated reads are complete.
- Result publication visibility follows admin settings.

## 3. End-to-end tests
- Admin login -> create question set -> create match -> open waiting room.
- Student joins by QR/link -> registration -> match start.
- Tug with 1–5 players per team -> answer rounds -> winner.
- Official Live Quiz -> simultaneous question -> admin Next -> leaderboard.
- Custom Quiz -> navigation, review, timer, submit confirmation, result reveal.
- Admin refresh/reconnect and student refresh/reconnect.
- Publish results and inspect archived summary/answer history.

## 4. Load and endurance
- Simulate up to 500 concurrent Quiz participants.
- Simulate 10 Tug participants.
- Burst simultaneous submissions at question deadline.
- Test reconnect storms and WebSocket churn.
- Run at least a 60-minute endurance test.
- Record p50/p95/p99 answer acknowledgement latency, event propagation latency, reconnect time, CPU/duration, errors, and archive completion time.
- Verify zero duplicate scoring and zero lost acknowledged answers.

## 5. Browser/device coverage
- Android Chrome, desktop Chrome, Firefox, Safari where available.
- Narrow mobile viewport, tablet, projector/desktop.
- Reduced-motion and muted-sound modes.
- Slow/unstable network and offline informational state.
- No horizontal overflow, clipped controls, or inaccessible touch targets.

## 6. Security and privacy
- Admin authorization and session expiry.
- Match-scoped student tokens and duplicate ID prevention.
- Rate limiting and input validation.
- No secrets in client bundles, source, logs, or test reports.
- Visibility-change detection is logging only; never auto-submit on tab switch.
- PWA caches static shell only, not private API/game data.
- Minimize student data and verify archive retention policy.

## 7. Acceptance targets
Initial engineering targets, not guarantees:
- p95 answer acknowledgement under 500 ms under the defined test environment.
- p99 under 1 second under the defined test environment.
- Reconnect within 5 seconds after network recovery under the defined test environment.
- Zero duplicate scoring.
- Zero lost acknowledged answers.
- All 500 simulated participants can join and complete a quiz without server-side correctness failures.

Document actual test environment and results; do not claim targets passed until measured.
