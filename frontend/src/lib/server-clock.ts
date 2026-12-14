/**
 * Estimates server time from protocol timestamps.
 * The midpoint calculation reduces network-latency bias; callers should refresh
 * the estimate whenever a server message includes serverNowMs.
 */
export class ServerClock {
  private offsetMs = 0;
  private synchronized = false;

  synchronize(serverNowMs: number, requestStartedAtMs = Date.now(), receivedAtMs = Date.now()): void {
    if (!Number.isFinite(serverNowMs) || !Number.isFinite(requestStartedAtMs) || !Number.isFinite(receivedAtMs)) {
      return;
    }
    const midpoint = requestStartedAtMs + Math.max(0, receivedAtMs - requestStartedAtMs) / 2;
    const nextOffset = serverNowMs - midpoint;
    if (!this.synchronized) {
      this.offsetMs = nextOffset;
      this.synchronized = true;
      return;
    }
    // Smooth later samples to avoid visible timer jumps from variable latency.
    this.offsetMs = this.offsetMs * 0.75 + nextOffset * 0.25;
  }

  now(): number {
    return Date.now() + this.offsetMs;
  }

  remainingMs(deadlineAtMs: number | null | undefined): number | null {
    if (deadlineAtMs == null || !Number.isFinite(deadlineAtMs)) return null;
    return Math.max(0, Math.ceil(deadlineAtMs - this.now()));
  }

  get isSynchronized(): boolean {
    return this.synchronized;
  }

  get offset(): number {
    return this.offsetMs;
  }
}

export const serverClock = new ServerClock();
