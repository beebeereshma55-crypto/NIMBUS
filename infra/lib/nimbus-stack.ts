import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { ArchiveIamPolicy } from './constructs/archive-iam';
import { ArchiveTables } from './constructs/archive-tables';

export const NIMBUS_AWS_REGION = 'ap-southeast-2';

export type NimbusEnvironment = 'dev' | 'staging' | 'production';

export interface NimbusEnvironmentConfig {
  readonly environment: NimbusEnvironment;
  readonly tableNamePrefix: string;
  readonly pointInTimeRecovery: boolean;
  readonly deletionProtection: boolean;
  readonly removalPolicy: cdk.RemovalPolicy;
  readonly region: string;
}

export const NIMBUS_ENVIRONMENTS: Record<NimbusEnvironment, NimbusEnvironmentConfig> = {
  dev: {
    environment: 'dev',
    tableNamePrefix: 'dev-',
    pointInTimeRecovery: false,
    deletionProtection: false,
    removalPolicy: cdk.RemovalPolicy.DESTROY,
    region: NIMBUS_AWS_REGION,
  },
  staging: {
    environment: 'staging',
    tableNamePrefix: 'staging-',
    pointInTimeRecovery: false,
    deletionProtection: false,
    removalPolicy: cdk.RemovalPolicy.DESTROY,
    region: NIMBUS_AWS_REGION,
  },
  production: {
    environment: 'production',
    tableNamePrefix: 'production-',
    pointInTimeRecovery: true,
    deletionProtection: true,
    removalPolicy: cdk.RemovalPolicy.RETAIN,
    region: NIMBUS_AWS_REGION,
  },
};

/**
 * Resolves which environment stack(s) to synthesize.
 * Defaults strictly to `['dev']` so development and test commands never target production by default.
 */
export function resolveTargetEnvironments(rawEnv?: string): NimbusEnvironment[] {
  const normalized = rawEnv?.trim();
  if (!normalized) {
    return ['dev'];
  }
  if (normalized === 'all') {
    return ['dev', 'staging', 'production'];
  }
  if (normalized === 'dev' || normalized === 'staging' || normalized === 'production') {
    return [normalized];
  }
  throw new Error(
    `Invalid NIMBUS environment "${normalized}". Expected one of: dev, staging, production, all.`,
  );
}

/**
 * Properties for the NIMBUS completed-match archive CDK stack.
 */
export interface NimbusStackProps extends cdk.StackProps {
  /**
   * Target deployment environment (`dev`, `staging`, or `production`).
   */
  readonly environmentName: NimbusEnvironment;

  /**
   * Optional override for Point-in-Time Recovery (defaults to environment policy).
   */
  readonly pointInTimeRecovery?: boolean;
}

/**
 * AWS CDK stack defining NIMBUS completed-match DynamoDB archive tables
 * and least-privilege IAM policy definition in `ap-southeast-2`.
 */
export class NimbusStack extends cdk.Stack {
  public readonly environmentConfig: NimbusEnvironmentConfig;
  public readonly archiveTables: ArchiveTables;
  public readonly archiveIam: ArchiveIamPolicy;

  constructor(scope: Construct, id: string, props: NimbusStackProps) {
    const config = NIMBUS_ENVIRONMENTS[props.environmentName];
    if (!config) {
      throw new Error(`Unsupported environment: ${String(props.environmentName)}`);
    }

    const requestedRegion = props.env?.region;
    if (requestedRegion && requestedRegion !== NIMBUS_AWS_REGION) {
      throw new Error(
        `NIMBUS DynamoDB archive must deploy to ${NIMBUS_AWS_REGION}, received "${requestedRegion}".`,
      );
    }

    super(scope, id, {
      ...props,
      env: {
        ...props.env,
        region: NIMBUS_AWS_REGION,
      },
    });

    this.environmentConfig = config;

    const pitrEnabled = props.pointInTimeRecovery ?? config.pointInTimeRecovery;

    this.archiveTables = new ArchiveTables(this, 'ArchiveTables', {
      tableNamePrefix: config.tableNamePrefix,
      pointInTimeRecovery: pitrEnabled,
      deletionProtection: config.deletionProtection,
      removalPolicy: config.removalPolicy,
    });

    this.archiveIam = new ArchiveIamPolicy(this, 'ArchiveIam', {
      environment: config.environment,
      matchesTable: this.archiveTables.matchesTable,
      participantsTable: this.archiveTables.participantsTable,
      answersTable: this.archiveTables.answersTable,
    });

    cdk.Tags.of(this).add('Project', 'NIMBUS');
    cdk.Tags.of(this).add('Environment', config.environment);
    cdk.Tags.of(this).add('ManagedBy', 'aws-cdk');

    new cdk.CfnOutput(this, 'DeploymentRegion', {
      value: this.region,
      description: 'Authoritative AWS region for NIMBUS completed-match archive',
    });

    new cdk.CfnOutput(this, 'MatchesTableName', {
      value: this.archiveTables.matchesTable.tableName,
      description: 'Completed match summary and question snapshot table name',
    });

    new cdk.CfnOutput(this, 'ParticipantsTableName', {
      value: this.archiveTables.participantsTable.tableName,
      description: 'Match-scoped participant summary table name',
    });

    new cdk.CfnOutput(this, 'AnswersTableName', {
      value: this.archiveTables.answersTable.tableName,
      description: 'Write-sharded answer bundle chunk table name',
    });

    new cdk.CfnOutput(this, 'ArchivePolicyArn', {
      value: this.archiveIam.managedPolicy.managedPolicyArn,
      description: 'Proposed least-privilege IAM managed policy ARN for archive operations',
    });
  }
}
