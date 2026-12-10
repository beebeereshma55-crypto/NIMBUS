# NIMBUS Cloudflare Worker — Real-Time Engine & Archive Foundation

Local TypeScript implementation of the NIMBUS Cloudflare Worker (`worker/src/worker-entry.ts`), `GameCoordinator` and `GameRoom` Durable Objects, versioned WebSocket protocol, and Phase 2 DynamoDB archive integration.

> **Local-only status**: Do **not** run `wrangler deploy`, create Cloudflare secrets remotely, or create AWS resources without explicit approval.

## Structure

- `src/worker-entry.ts`: Cloudflare Worker `fetch` entrypoint + Durable Object exports (`GameCoordinator`, `GameRoom`).
- `src/durable-objects/game-coordinator.ts`: Global singleton coordinator enforcing single-active-match creation and idempotent routing.
- `src/durable-objects/game-room.ts`: Authoritative SQLite match engine with WebSocket Hibernation, server-authoritative Alarms, reconnection recovery, and Phase 2 archive outbox integration.
- `src/engine/`: Domain types, versioned SQLite migrations (`sqlite-migrations.ts`), and server timing/rate-limiting primitives (`timing.ts`).
- `src/protocol/`: Versioned Zod schemas for HTTP endpoints (`http-schemas.ts`) and WebSocket messages (`ws-protocol.ts`).
- `src/auth/`: CSPRNG opaque token hashing (`tokens.ts`) and HMAC-SHA256 admin verification (`admin-auth.ts`).
- `src/aws/` & `src/archive/`: Phase 2 Cloudflare Worker AWS SDK v3 DynamoDB client factory and fenced archive service.

## Admin Access\n\nSee [docs/ADMIN_ACCESS.md](../docs/ADMIN_ACCESS.md) for the project-operator role, local signing-secret setup, token generation, expiry and production handling. Generate local tokens with `npm run admin:token -- nimbus_operator 12` from this directory after creating `worker/.dev.vars`.\n\n## Local Setup & Validation

1. Copy `.env.example` to `.dev.vars` (gitignored) only if running `wrangler dev` locally; never commit `.dev.vars` or real credentials.
2. Run local checks:

```bash
cd worker
npm install
npm run build         # Strict TypeScript compilation
npm run types         # Regenerate worker-configuration.d.ts from wrangler.toml
npm run test:jest     # Unit tests + Phase 2 archive & DynamoDB Local integration tests
npm run test:do       # Vitest + Miniflare Durable Object SQLite & WS Hibernation tests
npm test              # Runs both Jest and Vitest suites
```

See [docs/REALTIME_ENGINE.md](../docs/REALTIME_ENGINE.md), [docs/WEBSOCKET_PROTOCOL.md](../docs/WEBSOCKET_PROTOCOL.md), and [docs/RECOVERY_AND_RECONNECTION.md](../docs/RECOVERY_AND_RECONNECTION.md) for full details.
