# NIMBUS AWS IAM Principal & Worker Credential Operations

Status: **Proposed local design only. No AWS IAM users, roles, policies, or access keys have been created.**

## 1. Selected Worker Authentication Decision

NIMBUS uses **dedicated least-privilege IAM credentials stored as encrypted Cloudflare Worker secrets** (one isolated IAM principal and policy per environment: `dev`, `staging`, `production`) in **`ap-southeast-2`**.

- Live gameplay runs exclusively in Cloudflare Workers + Durable Objects (`GameRoom`, `QuestionBank`).
- Workers sign DynamoDB requests via AWS SDK v3 (`@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`) using explicit Worker secret bindings (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`) and `AWS_REGION=ap-southeast-2`.
- Deployed Worker code disables the default AWS credential provider chain (`~/.aws`, EC2 IMDS, and `process.env` fallbacks).

---

## 2. Review of CDK `ArchiveIamPolicy` (`infra/lib/constructs/archive-iam.ts`)

The synthesized `AWS::IAM::ManagedPolicy` (`${env}-nimbus-archive-policy`) enforces strict least privilege:

| Statement Sid | Resource Scope (Exact ARN) | Allowed Actions | Access Patterns |
|---|---|---|---|
| `MatchesTableArchiveAccess` | `arn:aws:dynamodb:ap-southeast-2:<ACCOUNT_ID>:table/${env}-nimbus-matches` | `dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:UpdateItem`, `dynamodb:BatchWriteItem`, `dynamodb:Query` | AP1, AP2, AP5, AP8, AP9 |
| `MatchesCompletedAtIndexQuery` | `arn:aws:dynamodb:ap-southeast-2:<ACCOUNT_ID>:table/${env}-nimbus-matches/index/MatchesByCompletedAt` | `dynamodb:Query` | AP7 |
| `ParticipantsTableArchiveAccess` | `arn:aws:dynamodb:ap-southeast-2:<ACCOUNT_ID>:table/${env}-nimbus-participants` | `dynamodb:GetItem`, `dynamodb:BatchWriteItem`, `dynamodb:Query` | AP3, AP8, AP10 |
| `ParticipantsLeaderboardIndexQuery` | `arn:aws:dynamodb:ap-southeast-2:<ACCOUNT_ID>:table/${env}-nimbus-participants/index/LeaderboardByScore` | `dynamodb:Query` | AP6 |
| `AnswersTableArchiveAccess` | `arn:aws:dynamodb:ap-southeast-2:<ACCOUNT_ID>:table/${env}-nimbus-answers` | `dynamodb:BatchGetItem`, `dynamodb:BatchWriteItem`, `dynamodb:Query` | AP4, AP8, AP10 |

Additional policy guardrails:
- **Region Condition**: Every statement requires `"aws:RequestedRegion": "ap-southeast-2"`.
- **AWS-Managed Encryption**: Tables use `SSESpecification.SSEEnabled: true` (AWS-managed `aws/dynamodb` key), which requires no customer KMS `kms:*` permissions on the Worker policy.
- **Explicitly Excluded**: `dynamodb:*`, `dynamodb:Scan`, `dynamodb:DeleteTable`, `dynamodb:UpdateTable`, `dynamodb:DeleteItem`, `iam:*`, and `*` resource wildcards.

---

## 3. Proposed Dedicated IAM Principal Design (Per Environment)

Create **separate** programmatic-only IAM users only after explicit deployment approval:

| Environment | Proposed IAM User Name | Attached Policy | Console Login |
|---|---|---|---|
| `dev` | `nimbus-archive-worker-dev` | `dev-nimbus-archive-policy` | Disabled (no password / no MFA profile) |
| `staging` | `nimbus-archive-worker-staging` | `staging-nimbus-archive-policy` | Disabled |
| `production` | `nimbus-archive-worker-production` | `production-nimbus-archive-policy` | Disabled |

### Separation Rules
1. Never attach `production-nimbus-archive-policy` to `dev` or `staging` principals.
2. Never reuse the same access key pair across environments or across developer workstations.
3. Worker validation (`worker/src/aws/env.ts`) verifies that `DYNAMODB_*_TABLE` names match `${NIMBUS_ENV}-nimbus-*` and forbids `DYNAMODB_ENDPOINT` overrides when `NIMBUS_ENV=production`.
4. Never commit credentials or place fake key strings matching AWS key formats in source code, `wrangler.toml`, frontend bundles, tests, or documentation.

---

## 4. Access-Key Rotation Procedure (Zero-Downtime Dual-Key)

Rotate keys every **90 days** (or **30 days** during active Buildathon seasons) and immediately after major campus events or team offboarding:

1. **Verify current key slot**: Confirm the target IAM user (`nimbus-archive-worker-<env>`) currently has only one active key (`aws iam list-access-keys --user-name nimbus-archive-worker-<env>`).
2. **Create secondary key**: Generate key #2 in AWS IAM without touching key #1 (`aws iam create-access-key`). Keep key material strictly in memory / secure password vault during transfer; never write to repo files or terminal logs stored in VCS.
3. **Update Cloudflare Worker secrets**:
   ```bash
   # Target the exact Wrangler environment explicitly (--env dev | staging | production)
   npx wrangler secret put AWS_ACCESS_KEY_ID --env <env>
   npx wrangler secret put AWS_SECRET_ACCESS_KEY --env <env>
   ```
4. **Verify archive path**: Run a synthetic archive health check in `dev`/`staging` (or verify CloudWatch/Worker logs show zero `AWS_PERMISSION_DENIED` errors in `production`).
5. **Deactivate old key first**: Set key #1 to `Inactive` (`aws iam update-access-key --status Inactive`) and observe for 24 hours (or 30 minutes during scheduled maintenance) to confirm no Worker isolates still hold stale config.
6. **Delete old key**: Once confirmed clean, permanently delete key #1 (`aws iam delete-access-key`).

---

## 5. Emergency Key Revocation Runbook

If a credential is suspected leaked, logged, or compromised:

1. **Immediate containment (< 2 minutes)**:
   - Deactivate **or delete** the compromised access key in AWS IAM (`aws iam update-access-key --status Inactive` or `delete-access-key`), OR attach an explicit `Deny` policy (`"Effect": "Deny", "Action": "*", "Resource": "*"`) to `nimbus-archive-worker-<env>` if immediate full halt is required.
   - Note: Because live NIMBUS matches store authoritative state in Cloudflare `GameRoom` Durable Objects, revoking DynamoDB keys does **not** interrupt live quizzes or Tug of War matches; completed match archives simply remain safely queued in Durable Object `RETRY_PENDING` outbox state.
2. **Assess blast radius**:
   - Inspect AWS CloudTrail for all `dynamodb:*` calls made with the compromised `accessKeyId` (checking `eventTime`, `sourceIPAddress`, `awsRegion`, `eventName`, and `requestParameters.tableName`).
   - Verify whether any unauthorized `PutItem`/`UpdateItem`/`BatchWriteItem` calls occurred. (Because `archiveDigest` and `publishedVersion` are verified against Durable Object SQLite truth, tampering can be detected via digest comparison.)
3. **Recover**:
   - Issue a fresh access key on `nimbus-archive-worker-<env>`, update `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` via `wrangler secret put --env <env>`, and trigger Durable Object outbox replay for queued `RETRY_PENDING` matches.

---

## 6. CloudTrail & CloudWatch Monitoring

Enable and monitor the following before production launch:

1. **AWS CloudTrail (Management + DynamoDB Data Events)**:
   - Log all IAM management events (`CreateAccessKey`, `DeleteAccessKey`, `UpdateAccessKey`, `AttachUserPolicy`, `PutUserPolicy`) with alerts on any change outside approved maintenance windows.
   - Enable CloudTrail **DynamoDB Data Events** on `production-nimbus-matches`, `production-nimbus-participants`, and `production-nimbus-answers` to record `GetItem`, `PutItem`, `UpdateItem`, `BatchWriteItem`, `BatchGetItem`, and `Query` calls by `userIdentity.accessKeyId` and `sourceIPAddress`.
2. **Security & Anomalous Access Alerts**:
   - Alert on any `AccessDenied` / `Client.UnauthorizedOperation` / `InvalidSignatureException` bursts.
   - Alert on any API call from `nimbus-archive-worker-<env>` targeting a region other than `ap-southeast-2`.
   - Alert on unexpected `DeleteItem`, `Scan`, or `DeleteTable` attempts (which IAM blocks and logs as `AccessDenied`).
3. **Capacity & Outbox Health Alerts**:
   - CloudWatch alarms on `WriteThrottleEvents` and `ThrottledRequests` for `production-nimbus-participants` and `LeaderboardByScore`.
   - Worker telemetry alerts on `ARCHIVE_PERMISSION_DENIED` (permanent) and sustained `RETRY_PENDING` archive outbox backlog.
