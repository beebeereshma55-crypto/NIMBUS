import { classifyAwsError } from './errors';
import type { ArchiveMatchInput, ArchiveMatchResult } from './types';

export type OutboxStateStatus = 'PENDING' | 'RETRY_PENDING' | 'COMPLETED' | 'PERMANENT_FAILURE';

export interface DurableOutboxRecord {
  readonly matchId: string;
  readonly status: OutboxStateStatus;
  readonly attempts: number;
  readonly payload: ArchiveMatchInput;
  readonly lastErrorCode?: string;
  readonly lastAttemptAt?: string;
  readonly completedAt?: string;
}

export interface MatchArchiver {
  archiveMatch(input: ArchiveMatchInput): Promise<ArchiveMatchResult>;
}

/**
 * Models the GameRoom Durable Object outbox boundary:
 * - Live answer submission never touches DynamoDB.
 * - Match completion persists an immutable local outbox record in Durable Object SQLite.
 * - Asynchronous/alarm-driven flush retries DynamoDB without breaking or deleting
 *   the durable live match result when DynamoDB is unavailable.
 */
export class GameRoomArchiveOutbox {
  private record: DurableOutboxRecord | null = null;
  private readonly nowIso: () => string;

  constructor(nowIso: () => string = () => new Date().toISOString()) {
    this.nowIso = nowIso;
  }

  public enqueueCompletedMatch(payload: ArchiveMatchInput): DurableOutboxRecord {
    if (this.record && this.record.status === 'COMPLETED') {
      return this.record;
    }
    this.record = {
      matchId: payload.summary.matchId,
      status: 'PENDING',
      attempts: this.record?.attempts ?? 0,
      payload,
    };
    return this.record;
  }

  public getOutboxState(): DurableOutboxRecord | null {
    return this.record;
  }

  /**
   * Attempts asynchronous archival via Alarm/Worker without throwing on transient
   * DynamoDB outages, preserving durable local state for safe retries.
   */
  public async flushAsync(archiver: MatchArchiver): Promise<{
    readonly ok: boolean;
    readonly state: DurableOutboxRecord;
    readonly result?: ArchiveMatchResult;
  }> {
    if (!this.record) {
      throw new Error('No completed match outbox entry to flush');
    }
    if (this.record.status === 'COMPLETED') {
      return { ok: true, state: this.record };
    }

    const attemptCount = this.record.attempts + 1;
    const now = this.nowIso();

    try {
      const result = await archiver.archiveMatch(this.record.payload);
      this.record = {
        ...this.record,
        status: 'COMPLETED',
        attempts: attemptCount,
        lastAttemptAt: now,
        completedAt: now,
        lastErrorCode: undefined,
      };
      return { ok: true, state: this.record, result };
    } catch (err) {
      const classified = classifyAwsError(err);
      this.record = {
        ...this.record,
        status: classified.retryable ? 'RETRY_PENDING' : 'PERMANENT_FAILURE',
        attempts: attemptCount,
        lastAttemptAt: now,
        lastErrorCode: classified.code,
      };
      return { ok: false, state: this.record };
    }
  }
}
