export const DEFAULT_RECONNECT_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_DEADLINE_GRACE_MS = 0;
export const DEFAULT_STALE_INTERRUPTION_THRESHOLD_MS = 120 * 1000; // 2 minutes past missed deadline

/**
 * Computes the server-authoritative deadline timestamp in epoch milliseconds.
 */
export function computeDeadlineMs(startedAtMs: number, timeLimitSec: number): number {
  if (!Number.isFinite(startedAtMs) || startedAtMs < 0) {
    throw new Error('Invalid startedAtMs');
  }
  if (!Number.isFinite(timeLimitSec) || timeLimitSec <= 0) {
    throw new Error('timeLimitSec must be positive');
  }
  return startedAtMs + Math.round(timeLimitSec * 1000);
}

/**
 * Returns true strictly when server time exceeds deadline + optional grace.
 */
export function isDeadlinePassed(
  serverNowMs: number,
  deadlineAtMs: number,
  graceMs = DEFAULT_DEADLINE_GRACE_MS,
): boolean {
  return serverNowMs > deadlineAtMs + Math.max(0, graceMs);
}

/**
 * Computes non-negative remaining milliseconds until deadline.
 */
export function computeRemainingMs(serverNowMs: number, deadlineAtMs: number): number {
  return Math.max(0, deadlineAtMs - serverNowMs);
}

/**
 * Computes bounded non-negative server answer duration in milliseconds.
 */
export function computeServerDurationMs(
  startedAtMs: number,
  acceptedAtMs: number,
  timeLimitSec: number,
): number {
  const maxDurationMs = Math.round(timeLimitSec * 1000);
  const raw = acceptedAtMs - startedAtMs;
  return Math.max(0, Math.min(maxDurationMs, raw));
}

/**
 * Validates that an expected event sequence matches or does not trail stale updates.
 */
export function assertEventSeqNotStale(
  currentEventSeq: number,
  expectedEventSeq?: number,
): { readonly ok: boolean; readonly reason?: string } {
  if (expectedEventSeq === undefined) {
    return { ok: true };
  }
  if (expectedEventSeq !== currentEventSeq) {
    return {
      ok: false,
      reason: `Expected eventSeq ${expectedEventSeq} does not match current server eventSeq ${currentEventSeq}`,
    };
  }
  return { ok: true };
}

/**
 * Lightweight fixed/sliding-window rate limiter keyed by session or socket ID.
 */
export class WindowRateLimiter {
  private readonly timestampsByKey = new Map<string, number[]>();
  private readonly maxEvents: number;
  private readonly windowMs: number;

  constructor(maxEvents: number, windowMs: number) {
    this.maxEvents = maxEvents;
    this.windowMs = windowMs;
  }

  public allow(key: string, nowMs: number): boolean {
    const cutoff = nowMs - this.windowMs;
    if (this.timestampsByKey.size > 128) {
      this.prune(cutoff);
    }
    const prev = this.timestampsByKey.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);
    if (active.length >= this.maxEvents) {
      this.timestampsByKey.set(key, active);
      return false;
    }
    active.push(nowMs);
    this.timestampsByKey.set(key, active);
    return true;
  }

  public prune(cutoffMs: number): void {
    for (const [k, list] of this.timestampsByKey.entries()) {
      if (list.length === 0 || list[list.length - 1] <= cutoffMs) {
        this.timestampsByKey.delete(k);
      }
    }
  }

  public get trackedKeyCount(): number {
    return this.timestampsByKey.size;
  }

  public clear(key: string): void {
    this.timestampsByKey.delete(key);
  }
}
