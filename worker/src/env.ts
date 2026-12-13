import type { WorkerAwsEnv } from './aws/env';

/**
 * Minimal Durable Object namespace interface compatible with both
 * Cloudflare Workers runtime (`DurableObjectNamespace<T>`) and pure TS unit checks.
 */
export interface WorkerEnv extends WorkerAwsEnv {
  readonly GAME_COORDINATOR: DurableObjectNamespace;
  readonly GAME_ROOM: DurableObjectNamespace;
  readonly QUESTION_BANK?: DurableObjectNamespace;

  /**
   * Secret key used to verify admin authentication tokens (`Authorization: Bearer <token>`).
   * Must be injected via `wrangler secret put ADMIN_AUTH_SECRET` or `.dev.vars` locally.
   * Never hardcode defaults.
   */
  readonly ADMIN_AUTH_SECRET?: string;

  /**
   * Comma-separated allowlist of permitted browser `Origin` headers for WebSocket upgrades.
   * Example: "https://nimbus.pages.dev,http://localhost:5173"
   */
  readonly ALLOWED_ORIGINS?: string;
}
