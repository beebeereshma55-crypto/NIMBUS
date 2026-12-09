# NIMBUS Infrastructure as Code (AWS CDK v2)

Local AWS CDK v2 TypeScript project for the **NIMBUS** completed-match archive in **`ap-southeast-2`** (Asia Pacific — Sydney).

> **Local-only status**: This project synthesizes and validates CloudFormation templates locally. **Do not run `cdk deploy` or `cdk bootstrap`** and **do not create any AWS resources or credentials** without explicit project approval.

## Architecture Boundary

NIMBUS uses a **Cloudflare-first** architecture:

- **Frontend**: React + Vite + TypeScript + Tailwind PWA hosted on **Cloudflare Pages**
- **API & Auth**: **Cloudflare Workers**
- **Live Match Authority & WebSockets**: **Cloudflare `GameRoom` Durable Objects** + SQLite + WebSocket Hibernation
- **Question Library**: **Cloudflare `QuestionBank` Durable Objects** + SQLite
- **Completed Match Archive**: **Amazon DynamoDB (`ap-southeast-2`)** — asynchronous, idempotent archive of completed matches only

Live gameplay never queries or writes to DynamoDB synchronously. No EC2, Nginx, PM2, Redis, Supabase, Neon, or Socket.io servers are defined or used.

## Directory Layout

- `bin/nimbus.ts`: CDK app entry point; defaults strictly to `dev` (`NimbusArchive-dev`) in `ap-southeast-2`.
- `lib/nimbus-stack.ts`: Stack definition, environment configuration (`dev`, `staging`, `production`), region guardrails, tags, and outputs.
- `lib/constructs/archive-tables.ts`: Reusable `ArchiveTables` construct defining the three DynamoDB tables and two multi-attribute GSIs from [docs/DATA_MODEL.md](../docs/DATA_MODEL.md).
- `lib/constructs/archive-iam.ts`: Reusable `ArchiveIamPolicy` construct synthesizing a standalone least-privilege `AWS::IAM::ManagedPolicy` definition (no IAM users, access keys, or roles created).
- `test/nimbus-stack.test.ts`: Jest + `aws-cdk-lib/assertions` test suite.

## Environments

| Environment | Table Name Prefix | PITR | Deletion Protection | Removal Policy | Region |
|---|---|---|---|---|---|
| `dev` (default) | `dev-` | Disabled | Disabled | `DESTROY` | `ap-southeast-2` |
| `staging` | `staging-` | Disabled (configurable override) | Disabled | `DESTROY` | `ap-southeast-2` |
| `production` | `production-` | Enabled | Enabled | `RETAIN` | `ap-southeast-2` |

`resolveTargetEnvironments()` defaults to `['dev']`. Development and test commands never target `production` unless `-c env=production` (or `NIMBUS_ENV=production`) is explicitly passed.

## DynamoDB Schema Summary

All tables use `PAY_PER_REQUEST` (On-Demand) billing and `AWS_MANAGED` server-side encryption at rest:

1. **`${env}-nimbus-matches`**
   - Key: `matchId` (`S`, `HASH`), `recordType` (`S`, `RANGE`)
   - Sparse Multi-Attribute GSI `MatchesByCompletedAt`: `archiveScope` (`S`, `HASH`), `completedAt` (`S`, `RANGE`), `matchId` (`S`, `RANGE`), `INCLUDE` projection of summary metadata.
2. **`${env}-nimbus-participants`**
   - Key: `matchId` (`S`, `HASH`), `participantId` (`S`, `RANGE`)
   - Multi-Attribute GSI `LeaderboardByScore`: `matchId` (`S`, `HASH`), `negScoreMilli` (`N`, `RANGE`), `totalAnswerTimeMs` (`N`, `RANGE`), `participantId` (`S`, `RANGE`), `INCLUDE` projection of leaderboard fields (`studentId` and `visibilityChangeCount` are excluded).
   - **Student ID policy**: Stores the exact 7-digit `studentId` on the match-scoped participant item (not hashed or redacted), with no cross-match student profiles and per-match duplicate prevention enforced in the `GameRoom` / archive validation layer.
3. **`${env}-nimbus-answers`**
   - Key: `matchParticipantKey` (`S`, `HASH`), `chunkKey` (`S`, `RANGE`)
   - No GSIs.

## IAM Least Privilege

`ArchiveIamPolicy` synthesizes a standalone `AWS::IAM::ManagedPolicy` (`${env}-nimbus-archive-policy`) scoped separately to exact table ARNs and GSI `/index/<IndexName>` ARNs:

- `${env}-nimbus-matches` table: `dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:UpdateItem`, `dynamodb:BatchWriteItem`, `dynamodb:Query`
- `MatchesByCompletedAt` index: `dynamodb:Query`
- `${env}-nimbus-participants` table: `dynamodb:GetItem`, `dynamodb:BatchWriteItem`, `dynamodb:Query`
- `LeaderboardByScore` index: `dynamodb:Query`
- `${env}-nimbus-answers` table: `dynamodb:BatchGetItem`, `dynamodb:BatchWriteItem`, `dynamodb:Query`

Explicitly excluded: `dynamodb:*`, `dynamodb:Scan`, `dynamodb:DeleteTable`, `dynamodb:UpdateTable`, `dynamodb:DeleteItem`, and account-wide `*` resources. Every statement enforces `"aws:RequestedRegion": "ap-southeast-2"`. No IAM users, access keys, or roles are created.

For the full proposed per-environment IAM principal design, key rotation procedure, Cloudflare `wrangler secret` workflow, emergency revocation runbook, and CloudTrail monitoring plan, see [docs/AWS_CREDENTIALS_AND_IAM.md](../docs/AWS_CREDENTIALS_AND_IAM.md).

## Cloudflare Worker Credential Strategy

Cloudflare Workers run on Cloudflare's V8 isolate network outside AWS, so they **cannot** directly use an AWS IAM execution role or EC2/ECS instance metadata (IMDS) to obtain AWS credentials. Requests from the Cloudflare Worker archive consumer to DynamoDB (`dynamodb.ap-southeast-2.amazonaws.com`) must be SigV4-signed using one of the following approved strategies (no real credentials or secrets have been generated):

### Option 1 — Short-Lived AWS STS Credentials via Approved Federation / Credential Broker
- **Mechanism**: A dedicated, access-controlled federation broker (for example, an audited OIDC/mTLS exchange endpoint or AWS IAM Roles Anywhere / API Gateway + Lambda STS broker) verifies the Cloudflare Worker's signed service assertion and calls AWS STS (`AssumeRole` or `AssumeRoleWithWebIdentity`) for an environment-scoped IAM role that attaches only `${env}-nimbus-archive-policy`. The Worker caches the short-lived `AccessKeyId`, `SecretAccessKey`, and `SessionToken` (15–60 min TTL) in isolate memory and refreshes before expiry.
- **Security**: Eliminates long-lived static AWS keys in Cloudflare; compromises are time-bounded to the STS session TTL; CloudTrail records distinct session names.
- **Complexity & Operations**: Higher setup and operational complexity. Requires building, securing, and monitoring the credential-vending broker itself, plus handling broker availability/latency on cold isolate starts.

### Option 2 — Scoped Credentials Stored as Encrypted Worker Secrets with Mandatory Rotation
- **Mechanism**: Only after explicit approval, provision one dedicated programmatic IAM principal per environment (`dev`, `staging`, `production`) with console access disabled and **only** `${env}-nimbus-archive-policy` attached (plus optional `aws:RequestedRegion == ap-southeast-2` condition). Store `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` exclusively as encrypted Cloudflare Worker secrets (`wrangler secret put`), never in `wrangler.toml`, source control, frontend bundles, logs, or test fixtures.
- **Rotation Runbook**: Perform zero-downtime dual-key rotation every 30–90 days and immediately after major Buildathon events: create second key -> update Worker secret -> verify archive health -> deactivate old key -> observe -> delete old key.
- **Security**: Larger blast radius than STS because static keys remain valid until rotated or revoked; mitigated by strict table/action least privilege, per-environment isolation, and CloudTrail monitoring.
- **Complexity & Operations**: Lowest runtime complexity and latency (direct SigV4 signing from the Worker to DynamoDB with zero extra network hop).

### Trade-off Summary
- **Option 2** is the simplest operational path for an initial single-campus Buildathon deployment if an OIDC/mTLS broker is not yet provisioned, provided strict rotation and per-environment secret isolation are enforced.
- **Option 1** is recommended as the hardened long-term architecture if persistent multi-event production workloads require zero static AWS keys outside AWS.

## Local Validation Commands

```bash
cd infra
npm install
npm run build
npm test
npx cdk synth                 # Defaults strictly to NimbusArchive-dev
npx cdk synth -c env=all      # Synthesizes dev, staging, and production templates locally
```

## AWS CDK Bootstrap Requirement (For Future Approved Deployment Only)

AWS CDK v2 requires an account/region bootstrap stack (`CDKToolkit`) before running `cdk deploy`:

```bash
# DO NOT RUN until AWS deployment is explicitly approved:
# npx cdk bootstrap aws://<ACCOUNT_ID>/ap-southeast-2
```

Bootstrap provisions an S3 staging bucket, ECR repository, and CloudFormation execution/lookup IAM roles in `ap-southeast-2`. Because this stage is local-only, **do not run `cdk bootstrap` or `cdk deploy`**.
