import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import { Construct } from 'constructs';

export const MATCHES_BY_COMPLETED_AT_INDEX = 'MatchesByCompletedAt';
export const LEADERBOARD_BY_SCORE_INDEX = 'LeaderboardByScore';

/**
 * Configuration for the three NIMBUS DynamoDB archive tables.
 */
export interface ArchiveTablesProps {
  /**
   * Environment prefix applied to physical table names (for example, `dev-`, `staging-`, `production-`).
   */
  readonly tableNamePrefix: string;

  /**
   * Whether DynamoDB Point-in-Time Recovery (PITR) is enabled for the tables.
   */
  readonly pointInTimeRecovery: boolean;

  /**
   * Whether DynamoDB deletion protection is enabled for the tables.
   */
  readonly deletionProtection: boolean;

  /**
   * CloudFormation removal policy applied when the stack is deleted.
   */
  readonly removalPolicy: cdk.RemovalPolicy;
}

/**
 * Reusable CDK construct defining the three NIMBUS completed-match archive tables:
 * - `${tableNamePrefix}nimbus-matches` (with sparse multi-attribute GSI `MatchesByCompletedAt`)
 * - `${tableNamePrefix}nimbus-participants` (with multi-attribute GSI `LeaderboardByScore`)
 * - `${tableNamePrefix}nimbus-answers` (no GSIs)
 *
 * Live gameplay state never resides in DynamoDB; it remains in Cloudflare GameRoom Durable Objects.
 */
export class ArchiveTables extends Construct {
  public readonly matchesTable: dynamodb.Table;
  public readonly participantsTable: dynamodb.Table;
  public readonly answersTable: dynamodb.Table;

  constructor(scope: Construct, id: string, props: ArchiveTablesProps) {
    super(scope, id);

    const sharedTableDefaults = {
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      pointInTimeRecoverySpecification: {
        pointInTimeRecoveryEnabled: props.pointInTimeRecovery,
      },
      deletionProtection: props.deletionProtection,
      removalPolicy: props.removalPolicy,
    };

    // 1. nimbus-matches: completed match SUMMARY items and chunked SNAPSHOT#000000.. items.
    this.matchesTable = new dynamodb.Table(this, 'MatchesTable', {
      ...sharedTableDefaults,
      tableName: `${props.tableNamePrefix}nimbus-matches`,
      partitionKey: { name: 'matchId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'recordType', type: dynamodb.AttributeType.STRING },
    });

    this.matchesTable.addGlobalSecondaryIndex({
      indexName: MATCHES_BY_COMPLETED_AT_INDEX,
      partitionKey: { name: 'archiveScope', type: dynamodb.AttributeType.STRING },
      sortKeys: [
        { name: 'completedAt', type: dynamodb.AttributeType.STRING },
        { name: 'matchId', type: dynamodb.AttributeType.STRING },
      ],
      projectionType: dynamodb.ProjectionType.INCLUDE,
      nonKeyAttributes: [
        'title',
        'gameType',
        'mode',
        'archiveStatus',
        'resultsPublished',
        'resultRevealPolicy',
        'participantCount',
        'questionCount',
        'winnerTeamId',
        'tugOfWarOutcome',
        'createdByAdminId',
      ],
    });

    // 2. nimbus-participants: match-scoped participant summaries (exact 7-digit studentId stored on base item only).
    this.participantsTable = new dynamodb.Table(this, 'ParticipantsTable', {
      ...sharedTableDefaults,
      tableName: `${props.tableNamePrefix}nimbus-participants`,
      partitionKey: { name: 'matchId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'participantId', type: dynamodb.AttributeType.STRING },
    });

    // Multi-attribute GSI excludes studentId and visibilityChangeCount from projections.
    this.participantsTable.addGlobalSecondaryIndex({
      indexName: LEADERBOARD_BY_SCORE_INDEX,
      partitionKey: { name: 'matchId', type: dynamodb.AttributeType.STRING },
      sortKeys: [
        { name: 'negScoreMilli', type: dynamodb.AttributeType.NUMBER },
        { name: 'totalAnswerTimeMs', type: dynamodb.AttributeType.NUMBER },
        { name: 'participantId', type: dynamodb.AttributeType.STRING },
      ],
      projectionType: dynamodb.ProjectionType.INCLUDE,
      nonKeyAttributes: [
        'displayName',
        'teamId',
        'scoreMilli',
        'correctCount',
        'wrongCount',
        'unansweredCount',
        'answerBundleCount',
      ],
    });

    // 3. nimbus-answers: write-sharded answer bundle chunks (no GSIs).
    this.answersTable = new dynamodb.Table(this, 'AnswersTable', {
      ...sharedTableDefaults,
      tableName: `${props.tableNamePrefix}nimbus-answers`,
      partitionKey: { name: 'matchParticipantKey', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'chunkKey', type: dynamodb.AttributeType.STRING },
    });
  }
}
