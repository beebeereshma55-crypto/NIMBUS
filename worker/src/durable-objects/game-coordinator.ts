import { DurableObject } from 'cloudflare:workers';
import { sha256Canonical } from '../archive/chunking';
import {
  ADMIN_SESSION_TTL_MS,
  DEFAULT_SINGLE_ADMIN_ID,
  hashAdminPassword,
  runDummyPasswordWork,
  validateAdminPasswordPolicy,
  verifyAdminPasswordHash,
  verifyBootstrapPasswordConstantTime,
} from '../auth/admin-auth';
import { constantTimeEqual, generateSafeId } from '../auth/tokens';
import {
  COORDINATOR_MIGRATIONS,
  runSqliteMigrations,
  type SqlStorageLike,
} from '../engine/sqlite-migrations';
import type {
  CoordinatorMatchSummary,
  CreateMatchPayload,
  MatchStatus,
} from '../engine/types';
import type { WorkerEnv } from '../env';
import { CreateMatchRequestSchema, SafeIdSchema } from '../protocol/http-schemas';
import type { HostLifecycleCommandInput, GameRoom } from './game-room';

export class CoordinatorError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(`[${code}:${statusCode}] ${message}`);
    this.name = 'CoordinatorError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

interface RegistryRow extends Record<string, unknown> {
  match_id: string;
  title: string;
  status: MatchStatus;
  created_by_admin_id: string;
  created_at_ms: number;
  updated_at_ms: number;
  ended_at_ms: number | null;
}

interface IdempotencyRow extends Record<string, unknown> {
  request_id: string;
  admin_id: string;
  match_id: string;
  payload_hash: string;
  response_json: string;
  created_at_ms: number;
}

export interface CreateMatchResult {
  readonly match: CoordinatorMatchSummary;
  readonly idempotentReplay: boolean;
}

interface AdminCredentialRow extends Record<string, unknown> {
  id: number;
  admin_id: string;
  password_hash: string;
  password_version: number;
  initialized_at_ms: number;
  updated_at_ms: number;
}

interface AdminSessionRow extends Record<string, unknown> {
  session_id: string;
  session_token_hash: string;
  admin_id: string;
  password_version: number;
  created_at_ms: number;
  expires_at_ms: number;
  revoked_at_ms: number | null;
}

interface RateLimitRow extends Record<string, unknown> {
  rate_key: string;
  failed_count: number;
  window_started_at_ms: number;
  locked_until_ms: number;
  updated_at_ms: number;
}

const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const LOGIN_RATE_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes
const LOGIN_RATE_MAX_IP_FAILURES = 5;
const LOGIN_RATE_MAX_GLOBAL_FAILURES = 20;

export type AdminLoginOutcome =
  | {
      readonly ok: true;
      readonly adminId: string;
      readonly role: 'ADMIN';
      readonly sessionId: string;
      readonly issuedAtMs: number;
      readonly expiresAtMs: number;
    }
  | {
      readonly ok: false;
      readonly code: 'UNAUTHORIZED' | 'RATE_LIMITED' | 'AUTH_NOT_INITIALIZED';
      readonly message: string;
      readonly statusCode: 401 | 429 | 503;
      readonly retryAfterSec?: number;
    };

export type AdminSessionValidationOutcome =
  | {
      readonly valid: true;
      readonly adminId: string;
      readonly role: 'ADMIN';
      readonly sessionId: string;
      readonly issuedAtMs: number;
      readonly expiresAtMs: number;
    }
  | { readonly valid: false };

export type AdminChangePasswordOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: 'UNAUTHORIZED' | 'VALIDATION_ERROR';
      readonly message: string;
      readonly statusCode: 400 | 401;
    };

function mapRegistryRow(row: RegistryRow): CoordinatorMatchSummary {
  return {
    matchId: row.match_id,
    title: row.title,
    status: row.status,
    createdByAdminId: row.created_by_admin_id,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
    endedAtMs: row.ended_at_ms,
  };
}

/**
 * Global singleton Durable Object coordinating match creation, single-active-match
 * enforcement, match registry, and authorized routing to per-match GameRoom objects.
 */
export class GameCoordinator extends DurableObject<WorkerEnv> {
  private readonly sql: SqlStorageLike;
  private revokedTokensCache: Map<string, number> | null = null;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.sql = ctx.storage.sql as unknown as SqlStorageLike;

    ctx.blockConcurrencyWhile(async () => {
      runSqliteMigrations({
        sql: this.sql,
        transactionSync: (fn) => this.ctx.storage.transactionSync(fn),
        migrations: COORDINATOR_MIGRATIONS,
      });
    });
  }

  /**
   * Creates a new match if no other active match exists globally,
   * using deterministic idempotency keyed by `requestId`.
   */
  public async createMatch(params: {
    readonly adminId: string;
    readonly payload: CreateMatchPayload;
  }): Promise<CreateMatchResult> {
    const parsed = CreateMatchRequestSchema.safeParse(params.payload);
    if (!parsed.success) {
      throw new CoordinatorError(
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        400,
      );
    }
    const payload = parsed.data;
    const payloadHash = await sha256Canonical(payload);
    const nowMs = Date.now();
    const candidateMatchId = generateSafeId('m', 8);

    // Reconcile any potentially stale active registry row with authoritative GameRoom before reservation.
    await this.reconcileActiveMatch();

    const txOutcome = this.ctx.storage.transactionSync((): {
      readonly replay?: CreateMatchResult;
      readonly reservedMatch?: CoordinatorMatchSummary;
    } => {
      const existingIdem = this.sql
        .exec<IdempotencyRow>(
          'SELECT request_id, admin_id, match_id, payload_hash, response_json, created_at_ms FROM coordinator_idempotency WHERE request_id = ?',
          payload.requestId,
        )
        .toArray();

      if (existingIdem.length > 0) {
        const record = existingIdem[0];
        if (record.payload_hash !== payloadHash) {
          throw new CoordinatorError(
            'IDEMPOTENCY_KEY_CONFLICT',
            'requestId was already used with a different match payload',
            409,
          );
        }
        const saved = JSON.parse(record.response_json) as CoordinatorMatchSummary;
        return {
          replay: {
            match: saved,
            idempotentReplay: true,
          },
        };
      }

      const activeRows = this.sql
        .exec<RegistryRow>(
          `SELECT match_id, title, status, created_by_admin_id, created_at_ms, updated_at_ms, ended_at_ms
           FROM matches_registry
           WHERE status IN ('CREATED', 'LOBBY', 'IN_PROGRESS', 'PAUSED', 'INTERRUPTED')
           LIMIT 1`,
        )
        .toArray();

      if (activeRows.length > 0) {
        throw new CoordinatorError(
          'ACTIVE_MATCH_EXISTS',
          `An active match (${activeRows[0].match_id}, status=${activeRows[0].status}) is already in progress`,
          409,
        );
      }

      const summary: CoordinatorMatchSummary = {
        matchId: candidateMatchId,
        title: payload.title,
        status: 'CREATED',
        createdByAdminId: params.adminId,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
        endedAtMs: null,
      };

      try {
        this.sql.exec(
          `INSERT INTO matches_registry
            (match_id, title, status, created_by_admin_id, created_at_ms, updated_at_ms, ended_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, NULL)`,
          summary.matchId,
          summary.title,
          summary.status,
          summary.createdByAdminId,
          summary.createdAtMs,
          summary.updatedAtMs,
        );
      } catch (err) {
        // Partial unique index idx_single_active_match protects against any storage-level race.
        throw new CoordinatorError(
          'ACTIVE_MATCH_EXISTS',
          'Another active match already exists',
          409,
        );
      }

      this.sql.exec(
        `INSERT INTO coordinator_idempotency
          (request_id, admin_id, match_id, payload_hash, response_json, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)`,
        payload.requestId,
        params.adminId,
        summary.matchId,
        payloadHash,
        JSON.stringify(summary),
        nowMs,
      );

      return { reservedMatch: summary };
    });

    if (txOutcome.replay) {
      return txOutcome.replay;
    }

    const reserved = txOutcome.reservedMatch!;
    const roomNamespace = this.env.GAME_ROOM as unknown as DurableObjectNamespace<GameRoom>;
    const roomStub = roomNamespace.getByName(reserved.matchId);

    try {
      await roomStub.initializeMatch({
        matchId: reserved.matchId,
        adminId: params.adminId,
        payload,
      });
    } catch (err) {
      // Roll back registry reservation if GameRoom initialization failed so global slot is not wedged.
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('DELETE FROM coordinator_idempotency WHERE request_id = ?', payload.requestId);
        this.sql.exec('DELETE FROM matches_registry WHERE match_id = ?', reserved.matchId);
      });
      throw err;
    }

    return {
      match: reserved,
      idempotentReplay: false,
    };
  }

  /**
   * Reconciles any active registry row against the authoritative GameRoom Durable Object
   * so failed initializations or missed terminal syncs cannot permanently wedge the global lock.
   * Fails closed on unexpected RPC errors to avoid ever permitting two active matches.
   */
  public async reconcileActiveMatch(): Promise<CoordinatorMatchSummary | null> {
    const activeRows = this.sql
      .exec<RegistryRow>(
        `SELECT match_id, title, status, created_by_admin_id, created_at_ms, updated_at_ms, ended_at_ms
         FROM matches_registry
         WHERE status IN ('CREATED', 'LOBBY', 'IN_PROGRESS', 'PAUSED', 'INTERRUPTED')
         LIMIT 1`,
      )
      .toArray();
    if (activeRows.length === 0) {
      return null;
    }

    const active = activeRows[0];
    const roomNamespace = this.env.GAME_ROOM as unknown as DurableObjectNamespace<GameRoom>;
    const roomStub = roomNamespace.getByName(active.match_id);

    try {
      const snap = await roomStub.getEngineSnapshot();
      if (snap.status !== active.status) {
        const isTerminal = snap.status === 'COMPLETED' || snap.status === 'CANCELLED';
        const nowMs = Date.now();
        await this.syncMatchStatus({
          matchId: active.match_id,
          status: snap.status,
          updatedAtMs: Math.max(nowMs, active.updated_at_ms + 1),
          endedAtMs: isTerminal ? nowMs : null,
        });
        if (isTerminal) {
          return null;
        }
        return await this.getMatchStatus(active.match_id);
      }
      return mapRegistryRow(active);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const ageMs = Date.now() - active.created_at_ms;
      if ((msg.includes('NOT_FOUND') || msg.includes('not initialized')) && ageMs > 10_000) {
        // Orphaned reservation where GameRoom initialization never completed after grace window.
        this.ctx.storage.transactionSync(() => {
          this.sql.exec('DELETE FROM coordinator_idempotency WHERE match_id = ?', active.match_id);
          this.sql.exec('DELETE FROM matches_registry WHERE match_id = ?', active.match_id);
        });
        return null;
      }
      // Transient RPC failure: fail closed and keep active lock intact.
      return mapRegistryRow(active);
    }
  }

  public async getActiveMatch(): Promise<CoordinatorMatchSummary | null> {
    return this.reconcileActiveMatch();
  }

  public async getMatchStatus(matchId: string): Promise<CoordinatorMatchSummary | null> {
    if (!SafeIdSchema.safeParse(matchId).success) {
      throw new CoordinatorError('INVALID_IDENTIFIER', 'Invalid matchId format', 400);
    }
    const rows = this.sql
      .exec<RegistryRow>(
        `SELECT match_id, title, status, created_by_admin_id, created_at_ms, updated_at_ms, ended_at_ms
         FROM matches_registry
         WHERE match_id = ?`,
        matchId,
      )
      .toArray();
    return rows.length > 0 ? mapRegistryRow(rows[0]) : null;
  }

  public async listMatches(limit = 25): Promise<CoordinatorMatchSummary[]> {
    const bounded = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = this.sql
      .exec<RegistryRow>(
        `SELECT match_id, title, status, created_by_admin_id, created_at_ms, updated_at_ms, ended_at_ms
         FROM matches_registry
         ORDER BY created_at_ms DESC
         LIMIT ?`,
        bounded,
      )
      .toArray();
    return rows.map(mapRegistryRow);
  }

  /**
   * Synchronizes match lifecycle status from the authoritative GameRoom into the registry.
   */
  public async syncMatchStatus(params: {
    readonly matchId: string;
    readonly status: MatchStatus;
    readonly updatedAtMs: number;
    readonly endedAtMs?: number | null;
  }): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      const existing = this.sql
        .exec<{ updated_at_ms: number }>(
          'SELECT updated_at_ms FROM matches_registry WHERE match_id = ?',
          params.matchId,
        )
        .toArray();
      if (existing.length === 0) {
        return;
      }
      // Prevent stale status sync from overwriting newer updates.
      if (params.updatedAtMs < existing[0].updated_at_ms) {
        return;
      }
      this.sql.exec(
        `UPDATE matches_registry
         SET status = ?, updated_at_ms = ?, ended_at_ms = COALESCE(?, ended_at_ms)
         WHERE match_id = ?`,
        params.status,
        params.updatedAtMs,
        params.endedAtMs ?? null,
        params.matchId,
      );
    });
  }

  /**
   * Safely deletes a completed or cancelled match from coordinator registry and cleans its GameRoom.
   * Strictly rejects deleting any active match (CREATED, LOBBY, IN_PROGRESS, PAUSED, INTERRUPTED).
   */
  public async deleteMatch(matchId: string): Promise<{
    readonly deleted: true;
    readonly matchId: string;
    readonly previousStatus: MatchStatus;
  }> {
    if (!SafeIdSchema.safeParse(matchId).success) {
      throw new CoordinatorError('INVALID_IDENTIFIER', 'Invalid matchId format', 400);
    }

    await this.reconcileActiveMatch();
    const existing = await this.getMatchStatus(matchId);
    if (!existing) {
      throw new CoordinatorError('NOT_FOUND', 'Match not found', 404);
    }

    if (
      existing.status === 'CREATED' ||
      existing.status === 'LOBBY' ||
      existing.status === 'IN_PROGRESS' ||
      existing.status === 'PAUSED' ||
      existing.status === 'INTERRUPTED'
    ) {
      throw new CoordinatorError(
        'ACTIVE_MATCH_DELETE_FORBIDDEN',
        `Cannot delete active competition in status "${existing.status}". End or cancel the competition first.`,
        409,
      );
    }

    const roomNamespace = this.env.GAME_ROOM as unknown as DurableObjectNamespace<GameRoom>;
    const roomStub = roomNamespace.getByName(matchId);
    try {
      await roomStub.deleteMatchData();
    } catch {
      // Room may already be empty or uninitialized; proceed with coordinator cleanup.
    }

    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM coordinator_idempotency WHERE match_id = ?', matchId);
      this.sql.exec('DELETE FROM matches_registry WHERE match_id = ?', matchId);
    });

    return {
      deleted: true,
      matchId,
      previousStatus: existing.status,
    };
  }

  private ensureRevokedTokensCache(): Map<string, number> {
    if (this.revokedTokensCache) {
      return this.revokedTokensCache;
    }
    const nowMs = Date.now();
    const rows = this.sql
      .exec<{ token_key: string; expires_at_ms: number }>(
        'SELECT token_key, expires_at_ms FROM revoked_admin_tokens WHERE expires_at_ms > ?',
        nowMs,
      )
      .toArray();
    const cache = new Map<string, number>();
    for (const row of rows) {
      cache.set(row.token_key, row.expires_at_ms);
    }
    this.revokedTokensCache = cache;
    return cache;
  }

  /**
   * Revokes an admin token key (jti or token digest) until its expiry so Logout immediately
   * invalidates both Bearer header reuse and HttpOnly session cookies.
   */
  public async revokeAdminToken(params: {
    readonly tokenKey: string;
    readonly adminId: string;
    readonly expiresAtMs: number;
  }): Promise<void> {
    const nowMs = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM revoked_admin_tokens WHERE expires_at_ms <= ?', nowMs);
      this.sql.exec(
        `INSERT INTO revoked_admin_tokens (token_key, admin_id, revoked_at_ms, expires_at_ms)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(token_key) DO UPDATE SET
           revoked_at_ms = excluded.revoked_at_ms,
           expires_at_ms = excluded.expires_at_ms`,
        params.tokenKey,
        params.adminId,
        nowMs,
        params.expiresAtMs,
      );
    });
    const cache = this.ensureRevokedTokensCache();
    cache.set(params.tokenKey, params.expiresAtMs);
  }

  public async isAdminTokenRevoked(tokenKey: string): Promise<boolean> {
    const cache = this.ensureRevokedTokensCache();
    const expiresAtMs = cache.get(tokenKey);
    if (expiresAtMs === undefined) {
      return false;
    }
    if (expiresAtMs <= Date.now()) {
      cache.delete(tokenKey);
      return false;
    }
    return true;
  }

  private checkLoginRateLimits(
    clientIp: string,
    nowMs: number,
  ): { readonly allowed: true } | { readonly allowed: false; readonly retryAfterSec: number } {
    const keys = [`ip:${clientIp}`, 'global:admin_login'];
    let maxLockedUntil = 0;
    for (const key of keys) {
      const rows = this.sql
        .exec<RateLimitRow>(
          'SELECT rate_key, failed_count, window_started_at_ms, locked_until_ms, updated_at_ms FROM admin_login_rate_limits WHERE rate_key = ?',
          key,
        )
        .toArray();
      if (rows.length > 0 && rows[0].locked_until_ms > nowMs) {
        maxLockedUntil = Math.max(maxLockedUntil, rows[0].locked_until_ms);
      }
    }
    if (maxLockedUntil > nowMs) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((maxLockedUntil - nowMs) / 1000)),
      };
    }
    return { allowed: true };
  }

  private recordFailedLoginAttempt(clientIp: string, nowMs: number): void {
    const targets: ReadonlyArray<{ readonly key: string; readonly maxFailures: number }> = [
      { key: `ip:${clientIp}`, maxFailures: LOGIN_RATE_MAX_IP_FAILURES },
      { key: 'global:admin_login', maxFailures: LOGIN_RATE_MAX_GLOBAL_FAILURES },
    ];

    this.ctx.storage.transactionSync(() => {
      // Prune stale expired rate-limit entries
      this.sql.exec(
        'DELETE FROM admin_login_rate_limits WHERE locked_until_ms <= ? AND updated_at_ms < ?',
        nowMs,
        nowMs - LOGIN_RATE_WINDOW_MS * 2,
      );

      for (const target of targets) {
        const rows = this.sql
          .exec<RateLimitRow>(
            'SELECT rate_key, failed_count, window_started_at_ms, locked_until_ms, updated_at_ms FROM admin_login_rate_limits WHERE rate_key = ?',
            target.key,
          )
          .toArray();

        let nextCount = 1;
        let windowStart = nowMs;
        if (rows.length > 0 && nowMs - rows[0].window_started_at_ms < LOGIN_RATE_WINDOW_MS) {
          nextCount = rows[0].failed_count + 1;
          windowStart = rows[0].window_started_at_ms;
        }
        const lockedUntil = nextCount >= target.maxFailures ? nowMs + LOGIN_RATE_LOCKOUT_MS : 0;

        this.sql.exec(
          `INSERT INTO admin_login_rate_limits
            (rate_key, failed_count, window_started_at_ms, locked_until_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(rate_key) DO UPDATE SET
             failed_count = excluded.failed_count,
             window_started_at_ms = excluded.window_started_at_ms,
             locked_until_ms = excluded.locked_until_ms,
             updated_at_ms = excluded.updated_at_ms`,
          target.key,
          nextCount,
          windowStart,
          lockedUntil,
          nowMs,
        );
      }
    });
  }

  private clearIpLoginFailures(clientIp: string): void {
    this.sql.exec('DELETE FROM admin_login_rate_limits WHERE rate_key = ?', `ip:${clientIp}`);
  }

  /**
   * Authenticates the single administrator using PBKDF2-SHA256 verification and persistent rate limiting.
   * On first-ever login when no credential exists yet, atomically initializes the single administrator
   * from the server-side `ADMIN_BOOTSTRAP_PASSWORD` secret (ignored permanently thereafter).
   */
  public async authenticateAdminPassword(params: {
    readonly password: string;
    readonly clientIp: string;
    readonly sessionId: string;
    readonly sessionTokenHash: string;
    readonly sessionTtlMs?: number;
    readonly nowMs?: number;
  }): Promise<AdminLoginOutcome> {
    const nowMs = params.nowMs ?? Date.now();
    const rate = this.checkLoginRateLimits(params.clientIp, nowMs);
    if (!rate.allowed) {
      return {
        ok: false,
        code: 'RATE_LIMITED',
        message: 'Too many failed sign-in attempts. Please try again later.',
        statusCode: 429,
        retryAfterSec: rate.retryAfterSec,
      };
    }

    const existingRows = this.sql
      .exec<AdminCredentialRow>(
        'SELECT id, admin_id, password_hash, password_version, initialized_at_ms, updated_at_ms FROM admin_credentials WHERE id = 1',
      )
      .toArray();

    let adminId = DEFAULT_SINGLE_ADMIN_ID;
    let passwordVersion = 1;

    if (existingRows.length === 0) {
      const bootstrapSecret = this.env.ADMIN_BOOTSTRAP_PASSWORD?.trim();
      if (!bootstrapSecret || bootstrapSecret.length < 12) {
        await runDummyPasswordWork(params.password);
        return {
          ok: false,
          code: 'AUTH_NOT_INITIALIZED',
          message: 'Administrator password has not been initialized on the server.',
          statusCode: 503,
        };
      }

      const matchesBootstrap = await verifyBootstrapPasswordConstantTime(
        params.password,
        bootstrapSecret,
      );
      if (!matchesBootstrap) {
        await runDummyPasswordWork(params.password);
        this.recordFailedLoginAttempt(params.clientIp, nowMs);
        return {
          ok: false,
          code: 'UNAUTHORIZED',
          message: 'Invalid administrator credentials.',
          statusCode: 401,
        };
      }

      // First-time initialization: hash with PBKDF2-SHA256 + fresh random salt and store singleton row (id = 1)
      const initialHash = await hashAdminPassword(params.password);
      let initializedNow = false;
      this.ctx.storage.transactionSync(() => {
        const recheck = this.sql
          .exec<{ id: number; admin_id: string; password_version: number }>(
            'SELECT id, admin_id, password_version FROM admin_credentials WHERE id = 1',
          )
          .toArray();
        if (recheck.length === 0) {
          this.sql.exec(
            `INSERT INTO admin_credentials
              (id, admin_id, password_hash, password_version, initialized_at_ms, updated_at_ms)
             VALUES (1, ?, ?, 1, ?, ?)`,
            DEFAULT_SINGLE_ADMIN_ID,
            initialHash,
            nowMs,
            nowMs,
          );
          adminId = DEFAULT_SINGLE_ADMIN_ID;
          passwordVersion = 1;
          initializedNow = true;
        }
      });

      if (!initializedNow) {
        // Concurrent initialization won the race; fall through and verify against the stored hash.
        const current = this.sql
          .exec<AdminCredentialRow>(
            'SELECT id, admin_id, password_hash, password_version, initialized_at_ms, updated_at_ms FROM admin_credentials WHERE id = 1',
          )
          .one();
        const verified = await verifyAdminPasswordHash(params.password, current.password_hash);
        if (!verified) {
          this.recordFailedLoginAttempt(params.clientIp, nowMs);
          return {
            ok: false,
            code: 'UNAUTHORIZED',
            message: 'Invalid administrator credentials.',
            statusCode: 401,
          };
        }
        adminId = current.admin_id;
        passwordVersion = current.password_version;
      }
    } else {
      const cred = existingRows[0];
      const verified = await verifyAdminPasswordHash(params.password, cred.password_hash);
      if (!verified) {
        this.recordFailedLoginAttempt(params.clientIp, nowMs);
        return {
          ok: false,
          code: 'UNAUTHORIZED',
          message: 'Invalid administrator credentials.',
          statusCode: 401,
        };
      }
      adminId = cred.admin_id;
      passwordVersion = cred.password_version;
    }

    const ttlMs = params.sessionTtlMs ?? ADMIN_SESSION_TTL_MS;
    const expiresAtMs = nowMs + ttlMs;

    this.ctx.storage.transactionSync(() => {
      this.clearIpLoginFailures(params.clientIp);
      this.sql.exec('DELETE FROM admin_sessions WHERE expires_at_ms <= ?', nowMs);
      this.sql.exec(
        `INSERT INTO admin_sessions
          (session_id, session_token_hash, admin_id, password_version, created_at_ms, expires_at_ms, revoked_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`,
        params.sessionId,
        params.sessionTokenHash,
        adminId,
        passwordVersion,
        nowMs,
        expiresAtMs,
      );
    });

    return {
      ok: true,
      adminId,
      role: 'ADMIN',
      sessionId: params.sessionId,
      issuedAtMs: nowMs,
      expiresAtMs,
    };
  }

  /**
   * Validates an active server-side administrator session, checking token hash, expiry,
   * revocation state, and password version (so password changes immediately invalidate prior sessions).
   */
  public async validateAdminSession(params: {
    readonly sessionId: string;
    readonly sessionTokenHash: string;
    readonly nowMs?: number;
  }): Promise<AdminSessionValidationOutcome> {
    const nowMs = params.nowMs ?? Date.now();
    const sessionRows = this.sql
      .exec<AdminSessionRow>(
        `SELECT session_id, session_token_hash, admin_id, password_version, created_at_ms, expires_at_ms, revoked_at_ms
         FROM admin_sessions
         WHERE session_id = ?`,
        params.sessionId,
      )
      .toArray();
    if (sessionRows.length === 0) {
      return { valid: false };
    }
    const session = sessionRows[0];
    if (session.revoked_at_ms !== null || session.expires_at_ms <= nowMs) {
      return { valid: false };
    }
    if (!constantTimeEqual(session.session_token_hash, params.sessionTokenHash)) {
      return { valid: false };
    }

    const credRows = this.sql
      .exec<{ password_version: number }>(
        'SELECT password_version FROM admin_credentials WHERE id = 1',
      )
      .toArray();
    if (credRows.length === 0 || credRows[0].password_version !== session.password_version) {
      return { valid: false };
    }

    return {
      valid: true,
      adminId: session.admin_id,
      role: 'ADMIN',
      sessionId: session.session_id,
      issuedAtMs: session.created_at_ms,
      expiresAtMs: session.expires_at_ms,
    };
  }

  /**
   * Revokes a single administrator session on logout so replaying the cookie fails immediately.
   */
  public async revokeAdminSession(params: {
    readonly sessionId: string;
    readonly sessionTokenHash: string;
    readonly nowMs?: number;
  }): Promise<boolean> {
    const nowMs = params.nowMs ?? Date.now();
    const rows = this.sql
      .exec<AdminSessionRow>(
        'SELECT session_id, session_token_hash, revoked_at_ms FROM admin_sessions WHERE session_id = ?',
        params.sessionId,
      )
      .toArray();
    if (rows.length === 0) {
      return false;
    }
    if (!constantTimeEqual(rows[0].session_token_hash, params.sessionTokenHash)) {
      return false;
    }
    if (rows[0].revoked_at_ms !== null) {
      return false;
    }
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        'UPDATE admin_sessions SET revoked_at_ms = ? WHERE session_id = ?',
        nowMs,
        params.sessionId,
      );
      this.sql.exec('DELETE FROM admin_sessions WHERE expires_at_ms <= ?', nowMs);
    });
    return true;
  }

  /**
   * Verifies the authenticated admin's current password, enforces strength policy on the new password,
   * hashes the new password with a fresh salt, increments password_version, and revokes ALL sessions.
   */
  public async changeAdminPassword(params: {
    readonly sessionId: string;
    readonly sessionTokenHash: string;
    readonly currentPassword: string;
    readonly newPassword: string;
    readonly nowMs?: number;
  }): Promise<AdminChangePasswordOutcome> {
    const nowMs = params.nowMs ?? Date.now();
    const sessionCheck = await this.validateAdminSession({
      sessionId: params.sessionId,
      sessionTokenHash: params.sessionTokenHash,
      nowMs,
    });
    if (!sessionCheck.valid) {
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Administrator session is invalid or expired. Please sign in again.',
        statusCode: 401,
      };
    }

    const policy = validateAdminPasswordPolicy(params.newPassword);
    if (!policy.ok) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        message: policy.message,
        statusCode: 400,
      };
    }

    const credRows = this.sql
      .exec<AdminCredentialRow>(
        'SELECT id, admin_id, password_hash, password_version, initialized_at_ms, updated_at_ms FROM admin_credentials WHERE id = 1',
      )
      .toArray();
    if (credRows.length === 0) {
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Administrator session is invalid or expired. Please sign in again.',
        statusCode: 401,
      };
    }
    const cred = credRows[0];

    const currentMatches = await verifyAdminPasswordHash(
      params.currentPassword,
      cred.password_hash,
    );
    if (!currentMatches) {
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Current password is incorrect.',
        statusCode: 401,
      };
    }

    const nextHash = await hashAdminPassword(params.newPassword);
    let updated = false;
    this.ctx.storage.transactionSync(() => {
      const latest = this.sql
        .exec<{ password_version: number }>(
          'SELECT password_version FROM admin_credentials WHERE id = 1',
        )
        .toArray();
      if (latest.length === 0 || latest[0].password_version !== cred.password_version) {
        return;
      }
      this.sql.exec(
        `UPDATE admin_credentials
         SET password_hash = ?, password_version = password_version + 1, updated_at_ms = ?
         WHERE id = 1`,
        nextHash,
        nowMs,
      );
      this.sql.exec(
        'UPDATE admin_sessions SET revoked_at_ms = ? WHERE revoked_at_ms IS NULL',
        nowMs,
      );
      updated = true;
    });

    if (!updated) {
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Administrator session is invalid or expired. Please sign in again.',
        statusCode: 401,
      };
    }

    return { ok: true };
  }

  /**
   * Routes an authorized host lifecycle command to the target GameRoom and updates registry status.
   */
  public async routeHostCommand(params: {
    readonly matchId: string;
    readonly adminId: string;
    readonly command: HostLifecycleCommandInput;
  }): Promise<unknown> {
    const existing = await this.getMatchStatus(params.matchId);
    if (!existing) {
      throw new CoordinatorError('NOT_FOUND', `Match "${params.matchId}" not found`, 404);
    }

    const roomNamespace = this.env.GAME_ROOM as unknown as DurableObjectNamespace<GameRoom>;
    const roomStub = roomNamespace.getByName(params.matchId);

    let remainderRotationOffset: number | undefined;
    if (params.command.command === 'START_MATCH') {
      const row = this.sql
        .exec<{ value: number }>(
          'SELECT value FROM coordinator_counters WHERE name = ?',
          'tug_unique_rotation_seq',
        )
        .toArray();
      remainderRotationOffset = row.length > 0 ? row[0].value : 0;
    }

    const result = await roomStub.executeHostCommand({
      adminId: params.adminId,
      command: params.command,
      ...(remainderRotationOffset !== undefined ? { remainderRotationOffset } : {}),
    });

    const typedResult = result as {
      readonly status: MatchStatus;
      readonly serverNowMs: number;
      readonly completedAtMs?: number | null;
      readonly uniqueAllocationApplied?: boolean;
    };

    if (params.command.command === 'START_MATCH' && typedResult.uniqueAllocationApplied) {
      this.ctx.storage.transactionSync(() => {
        const nextVal = (remainderRotationOffset ?? 0) + 1;
        this.sql.exec(
          `INSERT INTO coordinator_counters (name, value)
           VALUES ('tug_unique_rotation_seq', ?)
           ON CONFLICT(name) DO UPDATE SET value = excluded.value`,
          nextVal,
        );
      });
    }

    const isTerminal =
      typedResult.status === 'COMPLETED' || typedResult.status === 'CANCELLED';

    await this.syncMatchStatus({
      matchId: params.matchId,
      status: typedResult.status,
      updatedAtMs: typedResult.serverNowMs,
      endedAtMs: isTerminal ? typedResult.completedAtMs ?? typedResult.serverNowMs : null,
    });

    return result;
  }
}
