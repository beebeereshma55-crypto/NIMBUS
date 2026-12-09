export const AUTHORITATIVE_AWS_REGION = 'ap-southeast-2' as const;

export type NimbusEnvironment = 'dev' | 'staging' | 'production';

export interface ArchiveTableNames {
  readonly matchesTable: string;
  readonly participantsTable: string;
  readonly answersTable: string;
}

/**
 * Canonical DynamoDB table names per environment, matching infra/lib/nimbus-stack.ts.
 */
export const ENVIRONMENT_TABLE_NAMES: Record<NimbusEnvironment, ArchiveTableNames> = {
  dev: {
    matchesTable: 'dev-nimbus-matches',
    participantsTable: 'dev-nimbus-participants',
    answersTable: 'dev-nimbus-answers',
  },
  staging: {
    matchesTable: 'staging-nimbus-matches',
    participantsTable: 'staging-nimbus-participants',
    answersTable: 'staging-nimbus-answers',
  },
  production: {
    matchesTable: 'production-nimbus-matches',
    participantsTable: 'production-nimbus-participants',
    answersTable: 'production-nimbus-answers',
  },
};

/**
 * Typed Cloudflare Worker environment bindings for AWS DynamoDB archive access.
 *
 * Security rules:
 * - `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` must be injected via encrypted
 *   Cloudflare Worker secrets (`wrangler secret put`) and must NEVER have source defaults.
 * - Never log, serialize, or expose this object to client bundles or HTTP responses.
 */
export interface WorkerAwsEnv {
  /** Target environment (`dev`, `staging`, or `production`). Defaults safely to `dev`. */
  readonly NIMBUS_ENV?: string;

  /** Must be `ap-southeast-2`. */
  readonly AWS_REGION?: string;

  /** Encrypted Worker secret: scoped IAM access key ID (no default). */
  readonly AWS_ACCESS_KEY_ID?: string;

  /** Encrypted Worker secret: scoped IAM secret access key (no default). */
  readonly AWS_SECRET_ACCESS_KEY?: string;

  /** Physical DynamoDB table name for nimbus-matches. */
  readonly DYNAMODB_MATCHES_TABLE?: string;

  /** Physical DynamoDB table name for nimbus-participants. */
  readonly DYNAMODB_PARTICIPANTS_TABLE?: string;

  /** Physical DynamoDB table name for nimbus-answers. */
  readonly DYNAMODB_ANSWERS_TABLE?: string;

  /**
   * Optional local DynamoDB endpoint (e.g. `http://127.0.0.1:18007`) for local/integration tests only.
   * Rejected in `production`.
   */
  readonly DYNAMODB_ENDPOINT?: string;
}

export interface ValidatedWorkerAwsConfig {
  readonly environment: NimbusEnvironment;
  readonly region: typeof AUTHORITATIVE_AWS_REGION;
  readonly credentials: {
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
  };
  readonly tables: ArchiveTableNames;
  readonly endpoint?: string;
}

export class WorkerConfigError extends Error {
  public readonly code = 'INVALID_WORKER_AWS_CONFIG';

  constructor(message: string) {
    super(message);
    this.name = 'WorkerConfigError';
  }
}

const VALID_ENVIRONMENTS: ReadonlySet<string> = new Set(['dev', 'staging', 'production']);

function parseEnvironment(rawEnv?: string): NimbusEnvironment {
  const normalized = rawEnv?.trim();
  if (!normalized) {
    return 'dev';
  }
  if (!VALID_ENVIRONMENTS.has(normalized)) {
    throw new WorkerConfigError(
      `Invalid NIMBUS_ENV "${normalized}". Expected one of: dev, staging, production.`,
    );
  }
  return normalized as NimbusEnvironment;
}

function requireNonEmptyBinding(value: string | undefined, bindingName: string): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    // Intentionally never echo any secret value or partial prefix in error output.
    throw new WorkerConfigError(`Missing required Worker binding: ${bindingName}`);
  }
  return trimmed;
}

function assertTablePrefixMatchesEnvironment(
  tableName: string,
  bindingName: string,
  env: NimbusEnvironment,
): void {
  const expectedPrefix = `${env}-nimbus-`;
  if (!tableName.startsWith(expectedPrefix)) {
    throw new WorkerConfigError(
      `${bindingName} ("${tableName}") must start with "${expectedPrefix}" for environment "${env}".`,
    );
  }
}

/**
 * Validates Cloudflare Worker AWS bindings without providing secret defaults
 * and without leaking credential material in error messages.
 */
export function validateWorkerAwsEnv(env: WorkerAwsEnv): ValidatedWorkerAwsConfig {
  const environment = parseEnvironment(env.NIMBUS_ENV);

  const region = requireNonEmptyBinding(env.AWS_REGION, 'AWS_REGION');
  if (region !== AUTHORITATIVE_AWS_REGION) {
    throw new WorkerConfigError(
      `Unsupported AWS_REGION "${region}". Authoritative NIMBUS archive region is "${AUTHORITATIVE_AWS_REGION}".`,
    );
  }

  const accessKeyId = requireNonEmptyBinding(env.AWS_ACCESS_KEY_ID, 'AWS_ACCESS_KEY_ID');
  const secretAccessKey = requireNonEmptyBinding(
    env.AWS_SECRET_ACCESS_KEY,
    'AWS_SECRET_ACCESS_KEY',
  );

  const defaults = ENVIRONMENT_TABLE_NAMES[environment];
  const matchesTable = env.DYNAMODB_MATCHES_TABLE?.trim() || defaults.matchesTable;
  const participantsTable =
    env.DYNAMODB_PARTICIPANTS_TABLE?.trim() || defaults.participantsTable;
  const answersTable = env.DYNAMODB_ANSWERS_TABLE?.trim() || defaults.answersTable;

  assertTablePrefixMatchesEnvironment(matchesTable, 'DYNAMODB_MATCHES_TABLE', environment);
  assertTablePrefixMatchesEnvironment(
    participantsTable,
    'DYNAMODB_PARTICIPANTS_TABLE',
    environment,
  );
  assertTablePrefixMatchesEnvironment(answersTable, 'DYNAMODB_ANSWERS_TABLE', environment);

  const endpoint = env.DYNAMODB_ENDPOINT?.trim() || undefined;
  if (endpoint && environment === 'production') {
    throw new WorkerConfigError(
      'DYNAMODB_ENDPOINT override is forbidden when NIMBUS_ENV is "production".',
    );
  }

  return {
    environment,
    region: AUTHORITATIVE_AWS_REGION,
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
    tables: {
      matchesTable,
      participantsTable,
      answersTable,
    },
    endpoint,
  };
}

/**
 * Produces a secret-free diagnostic summary safe for structured operational logs.
 */
export function getSafeWorkerAwsDiagnostics(config: ValidatedWorkerAwsConfig): {
  readonly environment: NimbusEnvironment;
  readonly region: string;
  readonly tables: ArchiveTableNames;
  readonly credentialsConfigured: boolean;
  readonly usingCustomEndpoint: boolean;
} {
  return {
    environment: config.environment,
    region: config.region,
    tables: config.tables,
    credentialsConfigured:
      config.credentials.accessKeyId.length > 0 && config.credentials.secretAccessKey.length > 0,
    usingCustomEndpoint: Boolean(config.endpoint),
  };
}
