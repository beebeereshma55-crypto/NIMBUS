import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import {
  NIMBUS_AWS_REGION,
  NimbusEnvironment,
  NimbusStack,
  resolveTargetEnvironments,
} from '../lib/nimbus-stack';

function synthStack(
  environmentName: NimbusEnvironment,
  overrides?: { pointInTimeRecovery?: boolean },
): { stack: NimbusStack; template: Template; json: Record<string, any> } {
  const app = new cdk.App();
  const stack = new NimbusStack(app, `TestNimbus-${environmentName}`, {
    environmentName,
    pointInTimeRecovery: overrides?.pointInTimeRecovery,
    env: { region: NIMBUS_AWS_REGION },
  });
  const template = Template.fromStack(stack);
  return { stack, template, json: template.toJSON() as Record<string, any> };
}

describe('NIMBUS Archive CDK Infrastructure', () => {
  test('defaults target environment to dev and never production', () => {
    expect(resolveTargetEnvironments()).toEqual(['dev']);
    expect(resolveTargetEnvironments('')).toEqual(['dev']);
    expect(resolveTargetEnvironments('   ')).toEqual(['dev']);
    expect(resolveTargetEnvironments('staging')).toEqual(['staging']);
    expect(resolveTargetEnvironments('production')).toEqual(['production']);
    expect(resolveTargetEnvironments('all')).toEqual(['dev', 'staging', 'production']);
    expect(() => resolveTargetEnvironments('prod')).toThrow(/Invalid NIMBUS environment/);
  });

  test('enforces ap-southeast-2 region across all environments and rejects other regions', () => {
    for (const envName of ['dev', 'staging', 'production'] as const) {
      const { stack, template } = synthStack(envName);
      expect(stack.region).toBe('ap-southeast-2');
      template.hasOutput('DeploymentRegion', {
        Value: 'ap-southeast-2',
      });
    }

    const app = new cdk.App();
    expect(
      () =>
        new NimbusStack(app, 'InvalidRegionStack', {
          environmentName: 'dev',
          env: { region: 'us-east-1' },
        }),
    ).toThrow(/ap-southeast-2/);
  });

  test('creates exactly three DynamoDB tables and zero unrelated compute/database/IAM user resources', () => {
    for (const envName of ['dev', 'staging', 'production'] as const) {
      const { template, json } = synthStack(envName);

      template.resourceCountIs('AWS::DynamoDB::Table', 3);
      template.resourceCountIs('AWS::IAM::ManagedPolicy', 1);

      // Verify no EC2, RDS, Lambda, IAM users, access keys, or roles exist.
      template.resourceCountIs('AWS::Lambda::Function', 0);
      template.resourceCountIs('AWS::RDS::DBInstance', 0);
      template.resourceCountIs('AWS::EC2::Instance', 0);
      template.resourceCountIs('AWS::EC2::VPC', 0);
      template.resourceCountIs('AWS::IAM::User', 0);
      template.resourceCountIs('AWS::IAM::AccessKey', 0);
      template.resourceCountIs('AWS::IAM::Role', 0);
      template.resourceCountIs('AWS::IAM::Policy', 0);

      const resourceTypes = Object.values(
        (json.Resources ?? {}) as Record<string, { Type: string }>,
      ).map((r) => r.Type);
      expect(new Set(resourceTypes)).toEqual(
        new Set(['AWS::DynamoDB::Table', 'AWS::IAM::ManagedPolicy']),
      );
    }
  });

  test('matches docs/DATA_MODEL.md exact table schemas, GSIs, projections, billing, and encryption', () => {
    const { template } = synthStack('dev');

    // 1. nimbus-matches
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'dev-nimbus-matches',
      BillingMode: 'PAY_PER_REQUEST',
      SSESpecification: { SSEEnabled: true },
      AttributeDefinitions: Match.arrayWith([
        { AttributeName: 'matchId', AttributeType: 'S' },
        { AttributeName: 'recordType', AttributeType: 'S' },
        { AttributeName: 'archiveScope', AttributeType: 'S' },
        { AttributeName: 'completedAt', AttributeType: 'S' },
      ]),
      KeySchema: [
        { AttributeName: 'matchId', KeyType: 'HASH' },
        { AttributeName: 'recordType', KeyType: 'RANGE' },
      ],
      LocalSecondaryIndexes: Match.absent(),
      GlobalSecondaryIndexes: [
        {
          IndexName: 'MatchesByCompletedAt',
          KeySchema: [
            { AttributeName: 'archiveScope', KeyType: 'HASH' },
            { AttributeName: 'completedAt', KeyType: 'RANGE' },
            { AttributeName: 'matchId', KeyType: 'RANGE' },
          ],
          Projection: {
            ProjectionType: 'INCLUDE',
            NonKeyAttributes: [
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
          },
        },
      ],
    });

    // 2. nimbus-participants
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'dev-nimbus-participants',
      BillingMode: 'PAY_PER_REQUEST',
      SSESpecification: { SSEEnabled: true },
      AttributeDefinitions: Match.arrayWith([
        { AttributeName: 'matchId', AttributeType: 'S' },
        { AttributeName: 'participantId', AttributeType: 'S' },
        { AttributeName: 'negScoreMilli', AttributeType: 'N' },
        { AttributeName: 'totalAnswerTimeMs', AttributeType: 'N' },
      ]),
      KeySchema: [
        { AttributeName: 'matchId', KeyType: 'HASH' },
        { AttributeName: 'participantId', KeyType: 'RANGE' },
      ],
      LocalSecondaryIndexes: Match.absent(),
      GlobalSecondaryIndexes: [
        {
          IndexName: 'LeaderboardByScore',
          KeySchema: [
            { AttributeName: 'matchId', KeyType: 'HASH' },
            { AttributeName: 'negScoreMilli', KeyType: 'RANGE' },
            { AttributeName: 'totalAnswerTimeMs', KeyType: 'RANGE' },
            { AttributeName: 'participantId', KeyType: 'RANGE' },
          ],
          Projection: {
            ProjectionType: 'INCLUDE',
            NonKeyAttributes: [
              'displayName',
              'teamId',
              'scoreMilli',
              'correctCount',
              'wrongCount',
              'unansweredCount',
              'answerBundleCount',
            ],
          },
        },
      ],
    });

    // Explicitly verify studentId and visibilityChangeCount are excluded from LeaderboardByScore.
    const tables = template.findResources('AWS::DynamoDB::Table');
    const participantsTable = Object.values(tables).find(
      (res) => res.Properties?.TableName === 'dev-nimbus-participants',
    );
    expect(participantsTable).toBeDefined();
    const leaderboardProjection: string[] =
      participantsTable!.Properties.GlobalSecondaryIndexes[0].Projection.NonKeyAttributes;
    expect(leaderboardProjection).not.toContain('studentId');
    expect(leaderboardProjection).not.toContain('visibilityChangeCount');

    // 3. nimbus-answers (no GSIs)
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'dev-nimbus-answers',
      BillingMode: 'PAY_PER_REQUEST',
      SSESpecification: { SSEEnabled: true },
      AttributeDefinitions: [
        { AttributeName: 'matchParticipantKey', AttributeType: 'S' },
        { AttributeName: 'chunkKey', AttributeType: 'S' },
      ],
      KeySchema: [
        { AttributeName: 'matchParticipantKey', KeyType: 'HASH' },
        { AttributeName: 'chunkKey', KeyType: 'RANGE' },
      ],
      GlobalSecondaryIndexes: Match.absent(),
      LocalSecondaryIndexes: Match.absent(),
    });
  });

  test('applies environment-specific table names, deletion protection, retention policy, and PITR', () => {
    const dev = synthStack('dev').template;
    const staging = synthStack('staging').template;
    const stagingWithPitr = synthStack('staging', { pointInTimeRecovery: true }).template;
    const prod = synthStack('production').template;

    // Dev & staging: Destroy, deletion protection off, PITR off by default
    for (const [envName, tpl] of [
      ['dev', dev],
      ['staging', staging],
    ] as const) {
      const tables = Object.values(tpl.findResources('AWS::DynamoDB::Table'));
      expect(tables).toHaveLength(3);
      for (const tbl of tables) {
        expect(tbl.Properties.TableName).toMatch(new RegExp(`^${envName}-nimbus-`));
        expect(tbl.Properties.DeletionProtectionEnabled).toBe(false);
        expect(tbl.Properties.PointInTimeRecoverySpecification).toEqual({
          PointInTimeRecoveryEnabled: false,
        });
        expect(tbl.DeletionPolicy).toBe('Delete');
        expect(tbl.UpdateReplacePolicy).toBe('Delete');
      }
    }

    // Staging with explicit PITR override
    for (const tbl of Object.values(stagingWithPitr.findResources('AWS::DynamoDB::Table'))) {
      expect(tbl.Properties.PointInTimeRecoverySpecification).toEqual({
        PointInTimeRecoveryEnabled: true,
      });
    }

    // Production: Retain, deletion protection enabled, PITR enabled
    const prodTables = Object.values(prod.findResources('AWS::DynamoDB::Table'));
    expect(prodTables).toHaveLength(3);
    expect(prodTables.map((t) => t.Properties.TableName).sort()).toEqual([
      'production-nimbus-answers',
      'production-nimbus-matches',
      'production-nimbus-participants',
    ]);
    for (const tbl of prodTables) {
      expect(tbl.Properties.DeletionProtectionEnabled).toBe(true);
      expect(tbl.Properties.PointInTimeRecoverySpecification).toEqual({
        PointInTimeRecoveryEnabled: true,
      });
      expect(tbl.DeletionPolicy).toBe('Retain');
      expect(tbl.UpdateReplacePolicy).toBe('Retain');
    }
  });

  test('enforces least-privilege IAM actions and separates table vs index ARNs', () => {
    const allowedActions = new Set([
      'dynamodb:GetItem',
      'dynamodb:PutItem',
      'dynamodb:UpdateItem',
      'dynamodb:BatchWriteItem',
      'dynamodb:BatchGetItem',
      'dynamodb:Query',
    ]);
    const forbiddenActions = new Set([
      'dynamodb:*',
      'dynamodb:Scan',
      'dynamodb:DeleteTable',
      'dynamodb:UpdateTable',
      'dynamodb:DeleteItem',
      '*',
    ]);

    const { template } = synthStack('production');
    const policies = Object.values(template.findResources('AWS::IAM::ManagedPolicy'));
    expect(policies).toHaveLength(1);

    const policyProps = policies[0].Properties;
    expect(policyProps.ManagedPolicyName).toBe('production-nimbus-archive-policy');

    const statements: Array<{
      Sid?: string;
      Effect: string;
      Action: string | string[];
      Resource: unknown;
      Condition?: Record<string, Record<string, string>>;
    }> = policyProps.PolicyDocument.Statement;

    expect(statements).toHaveLength(5);

    const sids = statements.map((s) => s.Sid);
    expect(sids).toEqual([
      'MatchesTableArchiveAccess',
      'MatchesCompletedAtIndexQuery',
      'ParticipantsTableArchiveAccess',
      'ParticipantsLeaderboardIndexQuery',
      'AnswersTableArchiveAccess',
    ]);

    for (const stmt of statements) {
      expect(stmt.Effect).toBe('Allow');
      expect(stmt.Condition).toEqual({
        StringEquals: {
          'aws:RequestedRegion': 'ap-southeast-2',
        },
      });
      const actions = Array.isArray(stmt.Action) ? stmt.Action : [stmt.Action];
      expect(actions.length).toBeGreaterThan(0);

      for (const action of actions) {
        expect(allowedActions.has(action)).toBe(true);
        expect(forbiddenActions.has(action)).toBe(false);
      }

      // Never allow wildcard "*" resource
      expect(stmt.Resource).not.toBe('*');
      expect(JSON.stringify(stmt.Resource)).not.toContain('arn:aws:dynamodb:*:*:table/*');
    }

    // Index statements only allow dynamodb:Query and specifically target index ARNs
    const matchesIndexStmt = statements.find((s) => s.Sid === 'MatchesCompletedAtIndexQuery')!;
    expect(matchesIndexStmt.Action).toBe('dynamodb:Query');
    expect(JSON.stringify(matchesIndexStmt.Resource)).toContain('/index/MatchesByCompletedAt');

    const participantsIndexStmt = statements.find(
      (s) => s.Sid === 'ParticipantsLeaderboardIndexQuery',
    )!;
    expect(participantsIndexStmt.Action).toBe('dynamodb:Query');
    expect(JSON.stringify(participantsIndexStmt.Resource)).toContain('/index/LeaderboardByScore');

    // Table statements target table ARNs directly without /index/*
    for (const sid of [
      'MatchesTableArchiveAccess',
      'ParticipantsTableArchiveAccess',
      'AnswersTableArchiveAccess',
    ]) {
      const stmt = statements.find((s) => s.Sid === sid)!;
      const serializedResource = JSON.stringify(stmt.Resource);
      expect(serializedResource).toContain('Fn::GetAtt');
      expect(serializedResource).not.toContain('/index/');
    }
  });

  test('contains no plaintext AWS credentials or secrets in synthesized templates', () => {
    const secretPatterns = [
      /AKIA[0-9A-Z]{16}/,
      /ASIA[0-9A-Z]{16}/,
      /AWS_SECRET_ACCESS_KEY/i,
      /AWS_ACCESS_KEY_ID/i,
      /SecretAccessKey/i,
      /aws_secret_access_key/i,
    ];

    for (const envName of ['dev', 'staging', 'production'] as const) {
      const { json } = synthStack(envName);
      const serialized = JSON.stringify(json);
      for (const pattern of secretPatterns) {
        expect(serialized).not.toMatch(pattern);
      }
    }
  });
});
