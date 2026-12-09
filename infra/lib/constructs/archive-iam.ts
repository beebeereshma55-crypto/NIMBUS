import * as iam from 'aws-cdk-lib/aws-iam';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import { Construct } from 'constructs';
import {
  LEADERBOARD_BY_SCORE_INDEX,
  MATCHES_BY_COMPLETED_AT_INDEX,
} from './archive-tables';

/**
 * Properties for synthesizing the least-privilege archive IAM policy definition.
 */
export interface ArchiveIamPolicyProps {
  /**
   * Environment identifier used to scope the proposed policy name.
   */
  readonly environment: string;

  /**
   * Completed match summary and question snapshot table.
   */
  readonly matchesTable: dynamodb.ITable;

  /**
   * Match-scoped participant summary table.
   */
  readonly participantsTable: dynamodb.ITable;

  /**
   * Partition-sharded answer bundle table.
   */
  readonly answersTable: dynamodb.ITable;

  /**
   * Authoritative AWS region enforced via IAM condition key. Defaults to `ap-southeast-2`.
   */
  readonly region?: string;
}

/**
 * Synthesizes a standalone, table- and index-scoped least-privilege IAM ManagedPolicy
 * definition matching NIMBUS access patterns AP1-AP10 in docs/DATA_MODEL.md.
 *
 * This construct intentionally does NOT create any IAM users, access keys, or IAM roles.
 * It only defines the proposed policy for local synthesis, review, and future binding
 * to an approved Cloudflare Worker credential strategy.
 */
export class ArchiveIamPolicy extends Construct {
  public readonly policyDocument: iam.PolicyDocument;
  public readonly managedPolicy: iam.ManagedPolicy;

  constructor(scope: Construct, id: string, props: ArchiveIamPolicyProps) {
    super(scope, id);

    const regionCondition = {
      StringEquals: {
        'aws:RequestedRegion': props.region ?? 'ap-southeast-2',
      },
    };

    this.policyDocument = new iam.PolicyDocument({
      statements: [
        // AP1 (PutItem/UpdateItem), AP2 (BatchWriteItem), AP5 (GetItem), AP8 (Query), AP9 (UpdateItem)
        new iam.PolicyStatement({
          sid: 'MatchesTableArchiveAccess',
          effect: iam.Effect.ALLOW,
          actions: [
            'dynamodb:GetItem',
            'dynamodb:PutItem',
            'dynamodb:UpdateItem',
            'dynamodb:BatchWriteItem',
            'dynamodb:Query',
          ],
          resources: [props.matchesTable.tableArn],
          conditions: regionCondition,
        }),
        // AP7 (Query recent completed matches via sparse GSI)
        new iam.PolicyStatement({
          sid: 'MatchesCompletedAtIndexQuery',
          effect: iam.Effect.ALLOW,
          actions: ['dynamodb:Query'],
          resources: [`${props.matchesTable.tableArn}/index/${MATCHES_BY_COMPLETED_AT_INDEX}`],
          conditions: regionCondition,
        }),
        // AP3 (BatchWriteItem), AP8 (GetItem), AP10 (Query participant IDs for export)
        new iam.PolicyStatement({
          sid: 'ParticipantsTableArchiveAccess',
          effect: iam.Effect.ALLOW,
          actions: [
            'dynamodb:GetItem',
            'dynamodb:BatchWriteItem',
            'dynamodb:Query',
          ],
          resources: [props.participantsTable.tableArn],
          conditions: regionCondition,
        }),
        // AP6 (Query ranked leaderboard via multi-attribute GSI)
        new iam.PolicyStatement({
          sid: 'ParticipantsLeaderboardIndexQuery',
          effect: iam.Effect.ALLOW,
          actions: ['dynamodb:Query'],
          resources: [`${props.participantsTable.tableArn}/index/${LEADERBOARD_BY_SCORE_INDEX}`],
          conditions: regionCondition,
        }),
        // AP4 (BatchWriteItem), AP8 (Query), AP10 (BatchGetItem)
        new iam.PolicyStatement({
          sid: 'AnswersTableArchiveAccess',
          effect: iam.Effect.ALLOW,
          actions: [
            'dynamodb:BatchGetItem',
            'dynamodb:BatchWriteItem',
            'dynamodb:Query',
          ],
          resources: [props.answersTable.tableArn],
          conditions: regionCondition,
        }),
      ],
    });

    this.managedPolicy = new iam.ManagedPolicy(this, 'ArchivePolicy', {
      managedPolicyName: `${props.environment}-nimbus-archive-policy`,
      description: `Least-privilege DynamoDB archive policy for NIMBUS (${props.environment})`,
      document: this.policyDocument,
    });
  }
}
