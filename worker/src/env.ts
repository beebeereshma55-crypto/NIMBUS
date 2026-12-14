import type { WorkerAwsEnv } from './aws/env';

/**
 * Minimal Durable Object namespace interface compatible with both
 * Cloudflare Workers runtime (`DurableObjectNamespace<T>`) and pure TS unit checks.
 */
export interface WorkerEnv extends WorkerAwsEnv {
  readonly GAME_COORDINATOR: DurableObjectNamespace;
  readonly GAME_ROOM: DurableObjectNamespace;
  readonly QUESTION_BANK?: DurableObjectNamespace;

  /** Optional until the Cloudflare D1 database and binding are provisioned. */
  readonly STUDENT_REGISTRY?: D1Database;

  /**
   * Secret key used to sign and verify HttpOnly administrator session cookies.
   * Must be injected via `wrangler secret put ADMIN_AUTH_SECRET` or `.dev.vars` locally.
   * Never hardcode defaults.
   */
  readonly ADMIN_AUTH_SECRET?: string;

  /**
   * One-time bootstrap password used ONLY when no administrator password has been
   * initialized yet in GameCoordinator storage. Ignored permanently after first initialization.
   * Must be injected via `wrangler secret put ADMIN_BOOTSTRAP_PASSWORD` or `.dev.vars` locally.
   */
  readonly ADMIN_BOOTSTRAP_PASSWORD?: string;

  /**
   * Comma-separated allowlist of permitted browser `Origin` headers for credentialed CORS
   * and WebSocket upgrades.
   * Example: "https://nimbus.pages.dev,http://localhost:3000"
   */
  readonly ALLOWED_ORIGINS?: string;
}
