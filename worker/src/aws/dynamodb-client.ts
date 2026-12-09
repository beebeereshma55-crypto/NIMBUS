import { DynamoDBClient, type DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { FetchHttpHandler } from '@smithy/fetch-http-handler';
import {
  type ValidatedWorkerAwsConfig,
  validateWorkerAwsEnv,
  type WorkerAwsEnv,
} from './env';

export interface CreateDynamoClientOptions {
  /**
   * Maximum SDK-level attempts. Defaults to `1` so NIMBUS's ArchiveService
   * maintains explicit control over backoff, jitter, error classification, and lease checks.
   */
  readonly maxAttempts?: number;

  /**
   * Request timeout in milliseconds for FetchHttpHandler. Defaults to `10_000`.
   */
  readonly requestTimeoutMs?: number;

  /**
   * Optional custom AWS SDK requestHandler (for mocked HTTP tests).
   */
  readonly requestHandler?: DynamoDBClientConfig['requestHandler'];
}

export interface WorkerDynamoContext {
  readonly config: ValidatedWorkerAwsConfig;
  readonly rawClient: DynamoDBClient;
  readonly docClient: DynamoDBDocumentClient;
}

/**
 * Creates a Cloudflare Worker-compatible AWS SDK v3 DynamoDB client bound explicitly
 * to Worker environment secrets and region.
 *
 * Never consults local `~/.aws` files, `process.env`, or EC2 instance metadata (IMDS).
 */
export function createWorkerDynamoContext(
  env: WorkerAwsEnv,
  options: CreateDynamoClientOptions = {},
): WorkerDynamoContext {
  const config = validateWorkerAwsEnv(env);

  const clientConfig: DynamoDBClientConfig = {
    region: config.region,
    credentials: {
      accessKeyId: config.credentials.accessKeyId,
      secretAccessKey: config.credentials.secretAccessKey,
    },
    // Explicitly disable Node default credential chain (~/.aws, IMDS, env fallback).
    credentialDefaultProvider: () => async () => {
      throw new Error('Default AWS credential chain is disabled in NIMBUS Worker');
    },
    maxAttempts: options.maxAttempts ?? 1,
    requestHandler:
      options.requestHandler ??
      new FetchHttpHandler({
        requestTimeout: options.requestTimeoutMs ?? 10_000,
      }),
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
  };

  const rawClient = new DynamoDBClient(clientConfig);
  const docClient = DynamoDBDocumentClient.from(rawClient, {
    marshallOptions: {
      removeUndefinedValues: true,
      convertEmptyValues: false,
    },
    unmarshallOptions: {
      wrapNumbers: false,
    },
  });

  return {
    config,
    rawClient,
    docClient,
  };
}
