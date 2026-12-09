import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  AUTHORITATIVE_AWS_REGION,
  createWorkerDynamoContext,
  getSafeWorkerAwsDiagnostics,
  redactSecretPatterns,
  validateWorkerAwsEnv,
  WorkerConfigError,
  type WorkerAwsEnv,
} from '../src';

const SYNTHETIC_KEY_ID = 'unit-test-key-id-placeholder';
const SYNTHETIC_SECRET = 'unit-test-secret-placeholder-value';

function validEnv(overrides: Partial<WorkerAwsEnv> = {}): WorkerAwsEnv {
  return {
    NIMBUS_ENV: 'dev',
    AWS_REGION: AUTHORITATIVE_AWS_REGION,
    AWS_ACCESS_KEY_ID: SYNTHETIC_KEY_ID,
    AWS_SECRET_ACCESS_KEY: SYNTHETIC_SECRET,
    DYNAMODB_MATCHES_TABLE: 'dev-nimbus-matches',
    DYNAMODB_PARTICIPANTS_TABLE: 'dev-nimbus-participants',
    DYNAMODB_ANSWERS_TABLE: 'dev-nimbus-answers',
    ...overrides,
  };
}

describe('Worker AWS credential contract & DynamoDB client factory', () => {
  test('validates dev, staging, and production bindings and enforces ap-southeast-2', () => {
    const devCfg = validateWorkerAwsEnv(validEnv({ NIMBUS_ENV: undefined }));
    expect(devCfg.environment).toBe('dev');
    expect(devCfg.region).toBe('ap-southeast-2');
    expect(devCfg.tables.matchesTable).toBe('dev-nimbus-matches');

    const stagingCfg = validateWorkerAwsEnv(
      validEnv({
        NIMBUS_ENV: 'staging',
        DYNAMODB_MATCHES_TABLE: undefined,
        DYNAMODB_PARTICIPANTS_TABLE: undefined,
        DYNAMODB_ANSWERS_TABLE: undefined,
      }),
    );
    expect(stagingCfg.environment).toBe('staging');
    expect(stagingCfg.tables).toEqual({
      matchesTable: 'staging-nimbus-matches',
      participantsTable: 'staging-nimbus-participants',
      answersTable: 'staging-nimbus-answers',
    });

    const prodCfg = validateWorkerAwsEnv(
      validEnv({
        NIMBUS_ENV: 'production',
        DYNAMODB_MATCHES_TABLE: 'production-nimbus-matches',
        DYNAMODB_PARTICIPANTS_TABLE: 'production-nimbus-participants',
        DYNAMODB_ANSWERS_TABLE: 'production-nimbus-answers',
      }),
    );
    expect(prodCfg.environment).toBe('production');
    expect(prodCfg.region).toBe('ap-southeast-2');
  });

  test('rejects missing secrets, invalid region, cross-env tables, and prod endpoint overrides', () => {
    expect(() => validateWorkerAwsEnv(validEnv({ AWS_REGION: 'us-east-1' }))).toThrow(
      WorkerConfigError,
    );
    expect(() => validateWorkerAwsEnv(validEnv({ AWS_REGION: '' }))).toThrow(
      /AWS_REGION/,
    );
    expect(() => validateWorkerAwsEnv(validEnv({ AWS_ACCESS_KEY_ID: '' }))).toThrow(
      /AWS_ACCESS_KEY_ID/,
    );
    expect(() => validateWorkerAwsEnv(validEnv({ AWS_SECRET_ACCESS_KEY: undefined }))).toThrow(
      /AWS_SECRET_ACCESS_KEY/,
    );
    expect(() => validateWorkerAwsEnv(validEnv({ NIMBUS_ENV: 'prod-invalid' }))).toThrow(
      /Invalid NIMBUS_ENV/,
    );
    expect(() =>
      validateWorkerAwsEnv(
        validEnv({
          NIMBUS_ENV: 'dev',
          DYNAMODB_MATCHES_TABLE: 'production-nimbus-matches',
        }),
      ),
    ).toThrow(/must start with "dev-nimbus-"/);
    expect(() =>
      validateWorkerAwsEnv(
        validEnv({
          NIMBUS_ENV: 'production',
          DYNAMODB_MATCHES_TABLE: 'production-nimbus-matches',
          DYNAMODB_PARTICIPANTS_TABLE: 'production-nimbus-participants',
          DYNAMODB_ANSWERS_TABLE: 'production-nimbus-answers',
          DYNAMODB_ENDPOINT: 'http://127.0.0.1:18007',
        }),
      ),
    ).toThrow(/forbidden/);
  });

  test('never leaks secrets in validation errors, diagnostics, or redacted logs', () => {
    const fakePatternKey = ['AKIA', '0000111122223333'].join('');
    try {
      validateWorkerAwsEnv({
        NIMBUS_ENV: 'dev',
        AWS_REGION: 'ap-southeast-2',
        AWS_ACCESS_KEY_ID: fakePatternKey,
        AWS_SECRET_ACCESS_KEY: '',
      });
      throw new Error('Expected failure');
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).not.toContain(fakePatternKey);
    }

    const cfg = validateWorkerAwsEnv(validEnv());
    const diag = getSafeWorkerAwsDiagnostics(cfg);
    const serialized = JSON.stringify(diag);
    expect(serialized).not.toContain(SYNTHETIC_KEY_ID);
    expect(serialized).not.toContain(SYNTHETIC_SECRET);
    expect(diag.credentialsConfigured).toBe(true);

    const redacted = redactSecretPatterns(
      `Failed with key ${fakePatternKey} SecretAccessKey=supersecret123 Credential=abc/20261210/ap-southeast-2/dynamodb/aws4_request, Signature=deadbeef`,
    );
    expect(redacted).not.toContain(fakePatternKey);
    expect(redacted).not.toContain('supersecret123');
    expect(redacted).not.toContain('deadbeef');
  });

  test('client factory configures explicit Worker credentials, region, and disables default chain', async () => {
    const ctx = createWorkerDynamoContext(validEnv());
    expect(ctx.config.region).toBe('ap-southeast-2');

    const resolvedRegion = await ctx.rawClient.config.region();
    expect(resolvedRegion).toBe('ap-southeast-2');

    const resolvedCreds = await ctx.rawClient.config.credentials();
    expect(resolvedCreds.accessKeyId).toBe(SYNTHETIC_KEY_ID);
    expect(resolvedCreds.secretAccessKey).toBe(SYNTHETIC_SECRET);

    const defaultProvider = ctx.rawClient.config.credentialDefaultProvider?.('any');
    expect(defaultProvider).toBeDefined();
    await expect(defaultProvider!()).rejects.toThrow(/disabled/);
  });

  test('worker/src contains no hardcoded credentials, ~/.aws chain, or Node-only fs credential imports', () => {
    const srcRoot = path.resolve(__dirname, '../src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name.endsWith('.ts')) {
          files.push(full);
        }
      }
    };
    walk(srcRoot);
    expect(files.length).toBeGreaterThanOrEqual(6);

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const codeWithoutComments = content
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(codeWithoutComments).not.toMatch(
        /fromIni|fromNodeProviderChain|credential-provider-node|credential-provider-ini/,
      );
      expect(codeWithoutComments).not.toMatch(/process\.env\.AWS_/);
      expect(codeWithoutComments).not.toMatch(/~\/\.aws/);
      expect(content).not.toMatch(/\b(AKIA|ASIA)[0-9A-Z]{16}\b/);
    }
  });
});
