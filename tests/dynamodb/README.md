# NIMBUS DynamoDB Local Validation & Test Suite

Reproducible schema, chunking, retry, fencing, pagination, Tug of War outcome, and privacy-projection tests for NIMBUS Phase 1 Option A (`nimbus-matches`, `nimbus-participants`, `nimbus-answers`) using **DynamoDB Local** and **synthetic fake data only**.

## Important Limitation

> **DynamoDB Local validation is NOT equivalent to AWS production load testing.**
>
> DynamoDB Local runs inside a single local JVM process backed by SQLite/memory. It validates table/GSI key schemas, multi-attribute GSI queries, `LastEvaluatedKey` pagination, `ConditionExpression` fencing, and item-size limits, **but it does NOT simulate**:
> - Real network RTT between Cloudflare Workers and `ap-southeast-2`
> - AWS distributed storage partitions or automatic partition splitting
> - Production `1,000 WCU/sec` / `3,000 RCU/sec` single-partition throttling enforcement or adaptive capacity
>
> Production-scale load testing must run against an isolated `ap-southeast-2` AWS test table only after explicit approval.

## Prerequisites

- **Java 17+** (`java -version`)
- **Python 3.10+** (`python3 --version`, standard library only — no external Python packages required)
- **DynamoDB Local (`v3.3.2` or newer supporting multi-attribute GSIs)**:
  Download from AWS (`https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.DownloadingAndRunning.html`) and extract to `/tmp/dynamodb-local-model-validation/` (or set `DYNAMODB_LOCAL_JAR` and `DYNAMODB_LOCAL_LIB`).

## Running the Automated Test Suite

```bash
python3 -m unittest discover -s tests/dynamodb -p "test_*.py" -v
```

Optional environment overrides:

```bash
DYNAMODB_LOCAL_JAR=/path/to/DynamoDBLocal.jar \
DYNAMODB_LOCAL_LIB=/path/to/DynamoDBLocal_lib \
DYNAMODB_LOCAL_PORT=18007 \
python3 -m unittest discover -s tests/dynamodb -p "test_*.py" -v
```

## Fixtures

- `fixtures/tug_and_quiz_sample.json`: Fake Tug of War match outcomes covering `HIGHER_SCORE`, `LOWER_AGGREGATE_TIME`, and `EXACT_TIE`.
- `fixtures/fake_match_fixtures.py`: Synthetic generators for 500-participant quizzes, negative Custom Mode scores, score/time ties, and oversized (`> 400 KB`) question snapshots and answer bundles.
