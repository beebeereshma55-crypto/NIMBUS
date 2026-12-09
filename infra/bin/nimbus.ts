#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import {
  NIMBUS_AWS_REGION,
  NimbusStack,
  resolveTargetEnvironments,
} from '../lib/nimbus-stack';

const app = new cdk.App();

const rawEnvContext = app.node.tryGetContext('env') as string | undefined;
const rawEnv = rawEnvContext ?? process.env.NIMBUS_ENV;
const targetEnvironments = resolveTargetEnvironments(rawEnv);

for (const environmentName of targetEnvironments) {
  new NimbusStack(app, `NimbusArchive-${environmentName}`, {
    environmentName,
    env: {
      account: process.env.CDK_DEFAULT_ACCOUNT,
      region: NIMBUS_AWS_REGION,
    },
    description: `NIMBUS completed-match DynamoDB archive infrastructure (${environmentName}, ${NIMBUS_AWS_REGION})`,
  });
}
