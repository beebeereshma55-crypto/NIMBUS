import {
  BatchGetCommand,
  BatchWriteCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import { MAX_BATCH_GET_KEYS, MAX_BATCH_WRITE_ITEMS } from './chunking';
import { ArchiveError, classifyAwsError } from './errors';
import type { BatchWriteStats } from './types';

export interface RetryOptions {
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly sleepFn?: (ms: number) => Promise<void>;
  readonly randomFn?: () => number;
}

export const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Computes exponential backoff with [0.5, 1.0] jitter bounded by `maxDelayMs`.
 */
export function computeBackoffDelayMs(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  randomFn: () => number = Math.random,
): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1));
  const jitterFactor = 0.5 + 0.5 * Math.min(1, Math.max(0, randomFn()));
  return Math.max(0, Math.round(exp * jitterFactor));
}

/**
 * Retries transient DynamoDB/network operations with exponential backoff + jitter.
 * Permanent validation, permission, and conditional conflict errors fail immediately.
 */
export async function withTransientRetry<T>(
  operation: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 5;
  const baseDelayMs = options.baseDelayMs ?? 50;
  const maxDelayMs = options.maxDelayMs ?? 2_000;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const randomFn = options.randomFn ?? Math.random;

  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return await operation();
    } catch (err) {
      const classified = classifyAwsError(err);
      if (!classified.retryable || attempt >= maxAttempts) {
        throw classified;
      }
      const delayMs = computeBackoffDelayMs(attempt, baseDelayMs, maxDelayMs, randomFn);
      await sleepFn(delayMs);
    }
  }
}

async function runBoundedPool<T, R>(
  items: readonly T[],
  maxConcurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const concurrency = Math.max(1, Math.min(maxConcurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runLane(): Promise<void> {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) {
        return;
      }
      results[current] = await worker(items[current]);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => runLane()));
  return results;
}

export interface BatchWriteRetryOptions extends RetryOptions {
  readonly maxConcurrency?: number;
}

/**
 * Writes items in <=25-item DynamoDB BatchWriteItem batches using bounded concurrency
 * and retries UnprocessedItems and transient errors with exponential backoff + jitter.
 *
 * Note: BatchWriteItem does not support ConditionExpression; idempotency and lease
 * safety are enforced by the fenced manifest protocol in ArchiveService.
 */
export async function batchWriteWithRetry(
  client: DynamoDBDocumentClient,
  tableName: string,
  items: readonly Record<string, unknown>[],
  options: BatchWriteRetryOptions = {},
): Promise<BatchWriteStats> {
  if (items.length === 0) {
    return { batchesSent: 0, retryCalls: 0, unprocessedRetriedItems: 0 };
  }

  const maxConcurrency = options.maxConcurrency ?? 2;
  const maxAttempts = options.maxAttempts ?? 8;
  const baseDelayMs = options.baseDelayMs ?? 50;
  const maxDelayMs = options.maxDelayMs ?? 2_000;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const randomFn = options.randomFn ?? Math.random;

  const batches: Record<string, unknown>[][] = [];
  for (let i = 0; i < items.length; i += MAX_BATCH_WRITE_ITEMS) {
    batches.push(items.slice(i, i + MAX_BATCH_WRITE_ITEMS));
  }

  const perBatchStats = await runBoundedPool(batches, maxConcurrency, async (batch) => {
    let requestItems: Record<
      string,
      Array<{ PutRequest: { Item: Record<string, unknown> } }>
    > = {
      [tableName]: batch.map((item) => ({ PutRequest: { Item: item } })),
    };

    let attempt = 0;
    let retryCalls = 0;
    let unprocessedRetriedItems = 0;

    while (true) {
      attempt += 1;
      let response;
      try {
        response = await client.send(
          new BatchWriteCommand({
            RequestItems: requestItems,
          }),
        );
      } catch (err) {
        const classified = classifyAwsError(err);
        if (classified.retryable && attempt < maxAttempts) {
          retryCalls += 1;
          await sleepFn(computeBackoffDelayMs(attempt, baseDelayMs, maxDelayMs, randomFn));
          continue;
        }
        throw classified;
      }

      const unprocessed = response.UnprocessedItems ?? {};
      const remainingEntries = Object.values(unprocessed).reduce(
        (sum, list) => sum + (list?.length ?? 0),
        0,
      );

      if (remainingEntries === 0) {
        return { retryCalls, unprocessedRetriedItems };
      }

      if (attempt >= maxAttempts) {
        throw new ArchiveError({
          code: 'UNPROCESSED_ITEMS_EXHAUSTED',
          message: `BatchWriteItem left ${remainingEntries} UnprocessedItems on "${tableName}" after ${maxAttempts} attempts`,
          category: 'TRANSIENT',
          retryable: true,
        });
      }

      unprocessedRetriedItems += remainingEntries;
      retryCalls += 1;
      requestItems = unprocessed as typeof requestItems;
      await sleepFn(computeBackoffDelayMs(attempt, baseDelayMs, maxDelayMs, randomFn));
    }
  });

  return {
    batchesSent: batches.length,
    retryCalls: perBatchStats.reduce((sum, s) => sum + s.retryCalls, 0),
    unprocessedRetriedItems: perBatchStats.reduce(
      (sum, s) => sum + s.unprocessedRetriedItems,
      0,
    ),
  };
}

/**
 * Reads keys in <=100-key DynamoDB BatchGetItem batches with UnprocessedKeys retry.
 */
export async function batchGetWithRetry<T extends Record<string, unknown>>(
  client: DynamoDBDocumentClient,
  tableName: string,
  keys: readonly Record<string, unknown>[],
  options: RetryOptions = {},
): Promise<T[]> {
  if (keys.length === 0) {
    return [];
  }

  const maxAttempts = options.maxAttempts ?? 8;
  const baseDelayMs = options.baseDelayMs ?? 50;
  const maxDelayMs = options.maxDelayMs ?? 2_000;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const randomFn = options.randomFn ?? Math.random;

  const collected: T[] = [];
  for (let i = 0; i < keys.length; i += MAX_BATCH_GET_KEYS) {
    const chunkKeys = keys.slice(i, i + MAX_BATCH_GET_KEYS);
    let requestItems: Record<string, { Keys: Record<string, unknown>[] }> = {
      [tableName]: { Keys: [...chunkKeys] },
    };

    let attempt = 0;
    while (true) {
      attempt += 1;
      let response;
      try {
        response = await client.send(
          new BatchGetCommand({
            RequestItems: requestItems,
          }),
        );
      } catch (err) {
        const classified = classifyAwsError(err);
        if (classified.retryable && attempt < maxAttempts) {
          await sleepFn(computeBackoffDelayMs(attempt, baseDelayMs, maxDelayMs, randomFn));
          continue;
        }
        throw classified;
      }

      const items = (response.Responses?.[tableName] ?? []) as T[];
      collected.push(...items);

      const unprocessed = response.UnprocessedKeys ?? {};
      const remainingKeys = unprocessed[tableName]?.Keys?.length ?? 0;
      if (remainingKeys === 0) {
        break;
      }
      if (attempt >= maxAttempts) {
        throw new ArchiveError({
          code: 'UNPROCESSED_KEYS_EXHAUSTED',
          message: `BatchGetItem left ${remainingKeys} UnprocessedKeys on "${tableName}" after ${maxAttempts} attempts`,
          category: 'TRANSIENT',
          retryable: true,
        });
      }

      requestItems = unprocessed as typeof requestItems;
      await sleepFn(computeBackoffDelayMs(attempt, baseDelayMs, maxDelayMs, randomFn));
    }
  }

  return collected;
}
