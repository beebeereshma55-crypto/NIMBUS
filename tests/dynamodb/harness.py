"""
NIMBUS Phase 1 DynamoDB Local validation harness.

Implements the revised three-table Option A schema, collision-safe deterministic
chunking, fenced archive manifest protocol (lease + monotonic attempt + digest),
controlled-concurrency BatchWriteItem with UnprocessedItems retry, shared-rank
leaderboard cursor logic independent of participantId, Tug of War team outcome
persistence, and Worker-side privacy/result-reveal DTO projection.
"""

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import random
import re
import time
import urllib.error
import urllib.request
from typing import Any, Callable, Dict, List, Optional

MAX_DYNAMO_ITEM_BYTES = 400 * 1024  # 409,600 bytes
SAFE_CHUNK_PAYLOAD_BYTES = 256 * 1024  # 262,144 bytes
MAX_ANSWERS_PER_CHUNK = 200
MAX_BATCH_WRITE_ITEMS = 25
MAX_CHUNK_INDEX = 999_999  # 6-digit zero-padded SK capacity
SAFE_ID_PATTERN = re.compile(r"^[a-zA-Z0-9_-]{4,64}$")

_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class DynamoError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


class DynamoClient:
    """Minimal loopback HTTP client for DynamoDB Local JSON 1.0 protocol."""

    def __init__(self, endpoint: str):
        self.endpoint = endpoint

    def call(self, target: str, payload: Dict[str, Any]) -> Dict[str, Any]:
        body = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            self.endpoint,
            data=body,
            headers={
                "Content-Type": "application/x-amz-json-1.0",
                "X-Amz-Target": f"DynamoDB_20120810.{target}",
                "Authorization": (
                    "AWS4-HMAC-SHA256 "
                    "Credential=dummy/20261210/ap-southeast-2/dynamodb/aws4_request, "
                    "SignedHeaders=host;x-amz-date, Signature=dummy"
                ),
                "X-Amz-Date": "20261210T000000Z",
            },
            method="POST",
        )
        try:
            with _OPENER.open(req, timeout=15) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            err_raw = exc.read().decode("utf-8", errors="replace")
            try:
                err_json = json.loads(err_raw)
                err_type = err_json.get("__type", "UnknownError").split("#")[-1]
                err_msg = err_json.get("message") or err_json.get("Message") or err_raw
                raise DynamoError(err_type, err_msg) from exc
            except json.JSONDecodeError:
                raise DynamoError(f"HTTP_{exc.code}", err_raw) from exc


def validate_safe_id(identifier: str, label: str) -> None:
    """Rejects delimiter characters like '#' so composite PKs cannot collide."""
    if not isinstance(identifier, str) or not SAFE_ID_PATTERN.match(identifier):
        raise ValueError(
            f"Invalid {label} '{identifier}': must match {SAFE_ID_PATTERN.pattern}"
        )


def canonical_json_bytes(obj: Any) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":")).encode("utf-8")


def sha256_canonical(obj: Any) -> str:
    return hashlib.sha256(canonical_json_bytes(obj)).hexdigest()


def to_av(val: Any) -> Dict[str, Any]:
    if val is None:
        return {"NULL": True}
    if isinstance(val, bool):
        return {"BOOL": val}
    if isinstance(val, (int, float)):
        return {"N": str(val)}
    if isinstance(val, str):
        return {"S": val}
    if isinstance(val, list):
        return {"L": [to_av(v) for v in val]}
    if isinstance(val, dict):
        return {"M": {k: to_av(v) for k, v in val.items()}}
    raise TypeError(f"Unsupported type: {type(val)}")


def to_item(obj: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    return {k: to_av(v) for k, v in obj.items() if v is not None}


def from_av(av: Dict[str, Any]) -> Any:
    if "S" in av:
        return av["S"]
    if "N" in av:
        s = av["N"]
        return int(s) if s.lstrip("-").isdigit() else float(s)
    if "BOOL" in av:
        return av["BOOL"]
    if "NULL" in av:
        return None
    if "L" in av:
        return [from_av(x) for x in av["L"]]
    if "M" in av:
        return {k: from_av(v) for k, v in av["M"].items()}
    raise TypeError(f"Unsupported AttributeValue: {av}")


def from_item(item: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    return {k: from_av(v) for k, v in item.items()}


def estimate_ddb_item_bytes(item_dict: Dict[str, Any]) -> int:
    def size_of(val: Any) -> int:
        if val is None or isinstance(val, bool):
            return 1
        if isinstance(val, (int, float)):
            return 21
        if isinstance(val, str):
            return len(val.encode("utf-8"))
        if isinstance(val, list):
            return 3 + sum(1 + size_of(v) for v in val)
        if isinstance(val, dict):
            return 3 + sum(len(k.encode("utf-8")) + 1 + size_of(v) for k, v in val.items())
        return 0

    return sum(len(k.encode("utf-8")) + size_of(v) for k, v in item_dict.items() if v is not None) + 100


def create_nimbus_tables(caller: Callable[[str, Dict[str, Any]], Dict[str, Any]]) -> None:
    specs = [
        {
            "TableName": "nimbus-matches",
            "AttributeDefinitions": [
                {"AttributeName": "matchId", "AttributeType": "S"},
                {"AttributeName": "recordType", "AttributeType": "S"},
                {"AttributeName": "archiveScope", "AttributeType": "S"},
                {"AttributeName": "completedAt", "AttributeType": "S"},
            ],
            "KeySchema": [
                {"AttributeName": "matchId", "KeyType": "HASH"},
                {"AttributeName": "recordType", "KeyType": "RANGE"},
            ],
            "BillingMode": "PAY_PER_REQUEST",
            "GlobalSecondaryIndexes": [
                {
                    "IndexName": "MatchesByCompletedAt",
                    "KeySchema": [
                        {"AttributeName": "archiveScope", "KeyType": "HASH"},
                        {"AttributeName": "completedAt", "KeyType": "RANGE"},
                        {"AttributeName": "matchId", "KeyType": "RANGE"},
                    ],
                    "Projection": {
                        "ProjectionType": "INCLUDE",
                        "NonKeyAttributes": [
                            "title",
                            "gameType",
                            "mode",
                            "archiveStatus",
                            "resultsPublished",
                            "resultRevealPolicy",
                            "participantCount",
                            "questionCount",
                            "winnerTeamId",
                            "tugOfWarOutcome",
                            "createdByAdminId",
                        ],
                    },
                }
            ],
        },
        {
            "TableName": "nimbus-participants",
            "AttributeDefinitions": [
                {"AttributeName": "matchId", "AttributeType": "S"},
                {"AttributeName": "participantId", "AttributeType": "S"},
                {"AttributeName": "negScoreMilli", "AttributeType": "N"},
                {"AttributeName": "totalAnswerTimeMs", "AttributeType": "N"},
            ],
            "KeySchema": [
                {"AttributeName": "matchId", "KeyType": "HASH"},
                {"AttributeName": "participantId", "KeyType": "RANGE"},
            ],
            "BillingMode": "PAY_PER_REQUEST",
            "GlobalSecondaryIndexes": [
                {
                    "IndexName": "LeaderboardByScore",
                    "KeySchema": [
                        {"AttributeName": "matchId", "KeyType": "HASH"},
                        {"AttributeName": "negScoreMilli", "KeyType": "RANGE"},
                        {"AttributeName": "totalAnswerTimeMs", "KeyType": "RANGE"},
                        {"AttributeName": "participantId", "KeyType": "RANGE"},
                    ],
                    "Projection": {
                        "ProjectionType": "INCLUDE",
                        "NonKeyAttributes": [
                            "displayName",
                            "teamId",
                            "scoreMilli",
                            "correctCount",
                            "wrongCount",
                            "unansweredCount",
                            "answerBundleCount",
                        ],
                    },
                }
            ],
        },
        {
            "TableName": "nimbus-answers",
            "AttributeDefinitions": [
                {"AttributeName": "matchParticipantKey", "AttributeType": "S"},
                {"AttributeName": "chunkKey", "AttributeType": "S"},
            ],
            "KeySchema": [
                {"AttributeName": "matchParticipantKey", "KeyType": "HASH"},
                {"AttributeName": "chunkKey", "KeyType": "RANGE"},
            ],
            "BillingMode": "PAY_PER_REQUEST",
        },
    ]

    for spec in specs:
        caller("CreateTable", spec)
        desc = caller("DescribeTable", {"TableName": spec["TableName"]})["Table"]
        assert desc["TableStatus"] == "ACTIVE"
        for gsi in desc.get("GlobalSecondaryIndexes", []):
            assert gsi["IndexStatus"] == "ACTIVE"


def chunk_questions(match_id: str, questions: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    validate_safe_id(match_id, "matchId")
    ordered = sorted(questions, key=lambda q: (q["orderIndex"], q["questionId"]))
    chunks: List[List[Dict[str, Any]]] = []
    cur: List[Dict[str, Any]] = []
    cur_bytes = 0
    for q in ordered:
        q_bytes = len(canonical_json_bytes(q))
        if q_bytes > SAFE_CHUNK_PAYLOAD_BYTES:
            raise ValueError(f"Single question {q['questionId']} exceeds safe chunk limit")
        if cur and (cur_bytes + q_bytes > SAFE_CHUNK_PAYLOAD_BYTES):
            chunks.append(cur)
            cur = []
            cur_bytes = 0
        cur.append(q)
        cur_bytes += q_bytes
    if cur:
        chunks.append(cur)

    if len(chunks) > MAX_CHUNK_INDEX + 1:
        raise ValueError("Snapshot chunk count exceeds 6-digit identifier bound")

    total = len(chunks)
    items: List[Dict[str, Any]] = []
    for idx, ch in enumerate(chunks):
        item = {
            "matchId": match_id,
            "recordType": f"SNAPSHOT#{idx:06d}",
            "chunkIndex": idx,
            "totalChunks": total,
            "questionStartIndex": ch[0]["orderIndex"],
            "questionEndIndex": ch[-1]["orderIndex"],
            "chunkDigest": sha256_canonical(ch),
            "questions": ch,
        }
        assert estimate_ddb_item_bytes(item) < MAX_DYNAMO_ITEM_BYTES
        items.append(item)
    return items


def chunk_answers(
    match_id: str,
    participant_id: str,
    completed_at: str,
    answers: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    validate_safe_id(match_id, "matchId")
    validate_safe_id(participant_id, "participantId")
    ordered = sorted(answers, key=lambda a: (a["questionOrder"], a["questionId"]))

    chunks: List[List[Dict[str, Any]]] = []
    cur: List[Dict[str, Any]] = []
    cur_bytes = 0
    for ans in ordered:
        a_bytes = len(canonical_json_bytes(ans))
        if a_bytes > SAFE_CHUNK_PAYLOAD_BYTES:
            raise ValueError("Single answer exceeds safe chunk limit")
        if cur and (len(cur) >= MAX_ANSWERS_PER_CHUNK or cur_bytes + a_bytes > SAFE_CHUNK_PAYLOAD_BYTES):
            chunks.append(cur)
            cur = []
            cur_bytes = 0
        cur.append(ans)
        cur_bytes += a_bytes
    if cur:
        chunks.append(cur)

    if len(chunks) > MAX_CHUNK_INDEX + 1:
        raise ValueError("Answer chunk count exceeds 6-digit identifier bound")

    total = len(chunks)
    items: List[Dict[str, Any]] = []
    for idx, ch in enumerate(chunks):
        payload_bytes = len(canonical_json_bytes(ch))
        item = {
            "matchParticipantKey": f"{match_id}#{participant_id}",
            "chunkKey": f"CHUNK#{idx:06d}",
            "matchId": match_id,
            "participantId": participant_id,
            "chunkIndex": idx,
            "totalChunks": total,
            "answerCount": len(ch),
            "payloadBytes": payload_bytes,
            "chunkDigest": sha256_canonical(ch),
            "matchCompletedAt": completed_at,
            "answers": ch,
        }
        assert estimate_ddb_item_bytes(item) < MAX_DYNAMO_ITEM_BYTES
        items.append(item)
    return items


def validate_tug_of_war_outcome(summary: Dict[str, Any], participants: List[Dict[str, Any]]) -> None:
    if summary.get("gameType") != "TUG_OF_WAR":
        return
    outcome = summary.get("tugOfWarOutcome")
    if not outcome:
        raise ValueError("TUG_OF_WAR archive requires tugOfWarOutcome")
    teams = outcome["teams"]
    team_a, team_b = teams["A"], teams["B"]
    for t in (team_a, team_b):
        if participants and not (1 <= t["playerCount"] <= 5):
            raise ValueError(f"Tug team {t['teamId']} playerCount must be 1..5")
    if team_a["scoreMilli"] > team_b["scoreMilli"]:
        expected_winner, expected_reason = "A", "HIGHER_SCORE"
    elif team_b["scoreMilli"] > team_a["scoreMilli"]:
        expected_winner, expected_reason = "B", "HIGHER_SCORE"
    elif team_a["totalAnswerTimeMs"] < team_b["totalAnswerTimeMs"]:
        expected_winner, expected_reason = "A", "LOWER_AGGREGATE_TIME"
    elif team_b["totalAnswerTimeMs"] < team_a["totalAnswerTimeMs"]:
        expected_winner, expected_reason = "B", "LOWER_AGGREGATE_TIME"
    else:
        expected_winner, expected_reason = "TIE", "EXACT_TIE"

    if outcome["winnerTeamId"] != expected_winner:
        raise ValueError(f"winnerTeamId mismatch: {outcome['winnerTeamId']} != {expected_winner}")
    if outcome["tieBreakOutcome"] != expected_reason:
        raise ValueError(f"tieBreakOutcome mismatch: {outcome['tieBreakOutcome']} != {expected_reason}")


def batch_write_with_retry(
    table_name: str,
    items: List[Dict[str, Any]],
    caller: Callable[[str, Dict[str, Any]], Dict[str, Any]],
    max_concurrency: int = 2,
    max_attempts: int = 8,
    base_delay_s: float = 0.005,
) -> Dict[str, int]:
    """Controlled-concurrency BatchWriteItem with UnprocessedItems backoff + jitter."""
    if not items:
        return {"batchesSent": 0, "retryCalls": 0, "unprocessedRetriedItems": 0}

    batches = [
        items[i : i + MAX_BATCH_WRITE_ITEMS]
        for i in range(0, len(items), MAX_BATCH_WRITE_ITEMS)
    ]

    def send_one_batch(batch: List[Dict[str, Any]]) -> Dict[str, int]:
        request_items = {
            table_name: [{"PutRequest": {"Item": to_item(it)}} for it in batch]
        }
        attempt = 0
        retries = 0
        unprocessed_count = 0
        while request_items:
            attempt += 1
            try:
                resp = caller("BatchWriteItem", {"RequestItems": request_items})
            except DynamoError as err:
                if err.code in (
                    "ProvisionedThroughputExceededException",
                    "ThrottlingException",
                    "InternalServerError",
                ) and attempt < max_attempts:
                    retries += 1
                    time.sleep(base_delay_s * (2 ** (attempt - 1)) * random.uniform(0.5, 1.0))
                    continue
                raise

            unprocessed = resp.get("UnprocessedItems") or {}
            rem = sum(len(v) for v in unprocessed.values())
            if rem == 0:
                break
            if attempt >= max_attempts:
                raise RuntimeError(f"UnprocessedItems remained after {max_attempts} attempts")
            unprocessed_count += rem
            retries += 1
            request_items = unprocessed
            time.sleep(base_delay_s * (2 ** (attempt - 1)) * random.uniform(0.5, 1.0))
        return {"retries": retries, "unprocessed": unprocessed_count}

    total_retries = 0
    total_unprocessed = 0
    if max_concurrency <= 1 or len(batches) == 1:
        for b in batches:
            st = send_one_batch(b)
            total_retries += st["retries"]
            total_unprocessed += st["unprocessed"]
    else:
        with ThreadPoolExecutor(max_workers=max_concurrency) as pool:
            for st in pool.map(send_one_batch, batches):
                total_retries += st["retries"]
                total_unprocessed += st["unprocessed"]

    return {
        "batchesSent": len(batches),
        "retryCalls": total_retries,
        "unprocessedRetriedItems": total_unprocessed,
    }


def claim_archive_manifest(
    caller: Callable[[str, Dict[str, Any]], Dict[str, Any]],
    summary: Dict[str, Any],
    snapshot_count: int,
    participant_count: int,
    answer_bundle_count: int,
    archive_digest: str,
    worker_id: str,
    now_epoch_ms: int,
    lease_duration_ms: int = 30_000,
) -> Dict[str, Any]:
    """
    Fenced conditional claim on nimbus-matches SUMMARY.
    Prevents concurrent steals while lease is active, rejects completed matches,
    and increments monotonic archiveAttempt on valid retry takeover.
    """
    match_id = summary["matchId"]
    validate_safe_id(match_id, "matchId")
    lease_expires = now_epoch_ms + lease_duration_ms

    existing_resp = caller(
        "GetItem",
        {
            "TableName": "nimbus-matches",
            "Key": to_item({"matchId": match_id, "recordType": "SUMMARY"}),
            "ConsistentRead": True,
        },
    )
    existing = existing_resp.get("Item")
    if not existing:
        claim_doc = dict(summary)
        claim_doc.update(
            {
                "recordType": "SUMMARY",
                "archiveScope": "MATCH_SUMMARY",
                "snapshotChunkCount": snapshot_count,
                "participantCount": participant_count,
                "answerBundleCount": answer_bundle_count,
                "archiveDigest": archive_digest,
                "archiveStatus": "IN_PROGRESS",
                "archiveAttempt": 1,
                "archiveWorkerId": worker_id,
                "archiveLeaseExpiresAt": lease_expires,
            }
        )
        caller(
            "PutItem",
            {
                "TableName": "nimbus-matches",
                "Item": to_item(claim_doc),
                "ConditionExpression": "attribute_not_exists(matchId)",
            },
        )
        return {"claimed": True, "attempt": 1}

    ex_doc = from_item(existing)
    if ex_doc.get("archiveStatus") == "COMPLETED":
        return {"claimed": False, "reason": "ALREADY_COMPLETED", "doc": ex_doc}

    next_attempt = ex_doc["archiveAttempt"] + 1
    caller(
        "UpdateItem",
        {
            "TableName": "nimbus-matches",
            "Key": to_item({"matchId": match_id, "recordType": "SUMMARY"}),
            "UpdateExpression": (
                "SET archiveStatus = :inprog, archiveAttempt = :nextAtt, "
                "archiveWorkerId = :wid, archiveLeaseExpiresAt = :lease"
            ),
            "ConditionExpression": (
                "archiveStatus <> :completed AND archiveAttempt = :prevAtt "
                "AND archiveDigest = :digest "
                "AND (archiveStatus <> :inprog OR archiveLeaseExpiresAt < :nowMs)"
            ),
            "ExpressionAttributeValues": to_item(
                {
                    ":inprog": "IN_PROGRESS",
                    ":completed": "COMPLETED",
                    ":nextAtt": next_attempt,
                    ":prevAtt": ex_doc["archiveAttempt"],
                    ":digest": archive_digest,
                    ":wid": worker_id,
                    ":lease": lease_expires,
                    ":nowMs": now_epoch_ms,
                }
            ),
        },
    )
    return {"claimed": True, "attempt": next_attempt}


def finalize_archive_manifest(
    caller: Callable[[str, Dict[str, Any]], Dict[str, Any]],
    match_id: str,
    attempt: int,
    worker_id: str,
    archived_at: str,
) -> None:
    caller(
        "UpdateItem",
        {
            "TableName": "nimbus-matches",
            "Key": to_item({"matchId": match_id, "recordType": "SUMMARY"}),
            "UpdateExpression": "SET archiveStatus = :completed, archivedAt = :ts",
            "ConditionExpression": (
                "archiveStatus = :inprog AND archiveAttempt = :att AND archiveWorkerId = :wid"
            ),
            "ExpressionAttributeValues": to_item(
                {
                    ":completed": "COMPLETED",
                    ":inprog": "IN_PROGRESS",
                    ":att": attempt,
                    ":wid": worker_id,
                    ":ts": archived_at,
                }
            ),
        },
    )


def archive_match(
    caller: Callable[[str, Dict[str, Any]], Dict[str, Any]],
    summary: Dict[str, Any],
    questions: List[Dict[str, Any]],
    participants: List[Dict[str, Any]],
    answers_by_pid: Dict[str, List[Dict[str, Any]]],
    worker_id: str = "worker_default",
    now_epoch_ms: int = 1_796_847_000_000,
    participant_concurrency: int = 2,
    answer_concurrency: int = 4,
    simulate_crash_after_n_participants: Optional[int] = None,
) -> Dict[str, Any]:
    match_id = summary["matchId"]
    validate_safe_id(match_id, "matchId")
    validate_tug_of_war_outcome(summary, participants)

    snapshot_items = chunk_questions(match_id, questions)
    answer_items: List[Dict[str, Any]] = []
    participant_items: List[Dict[str, Any]] = []
    for p in sorted(participants, key=lambda x: x["participantId"]):
        validate_safe_id(p["participantId"], "participantId")
        p_ans = answers_by_pid.get(p["participantId"], [])
        chunks = chunk_answers(match_id, p["participantId"], summary["completedAt"], p_ans)
        answer_items.extend(chunks)
        p_copy = dict(p)
        p_copy["answerBundleCount"] = len(chunks)
        p_copy["negScoreMilli"] = -p_copy["scoreMilli"]
        participant_items.append(p_copy)

    archive_digest = sha256_canonical(
        {
            "matchId": match_id,
            "snapshotDigests": [s["chunkDigest"] for s in snapshot_items],
            "participantCount": len(participant_items),
            "answerDigests": [a["chunkDigest"] for a in answer_items],
        }
    )

    claim = claim_archive_manifest(
        caller,
        summary,
        len(snapshot_items),
        len(participant_items),
        len(answer_items),
        archive_digest,
        worker_id=worker_id,
        now_epoch_ms=now_epoch_ms,
    )
    if not claim["claimed"]:
        return {
            "status": "NOOP_ALREADY_COMPLETED",
            "batchWriteCalls": 0,
            "participantCount": claim["doc"]["participantCount"],
            "answerBundleCount": claim["doc"]["answerBundleCount"],
        }

    attempt_num = claim["attempt"]
    snap_stats = batch_write_with_retry("nimbus-matches", snapshot_items, caller, max_concurrency=1)

    if simulate_crash_after_n_participants is not None:
        partial_p = participant_items[:simulate_crash_after_n_participants]
        partial_pids = {p["participantId"] for p in partial_p}
        partial_a = [a for a in answer_items if a["participantId"] in partial_pids]
        batch_write_with_retry("nimbus-participants", partial_p, caller, max_concurrency=participant_concurrency)
        batch_write_with_retry("nimbus-answers", partial_a, caller, max_concurrency=answer_concurrency)
        caller(
            "UpdateItem",
            {
                "TableName": "nimbus-matches",
                "Key": to_item({"matchId": match_id, "recordType": "SUMMARY"}),
                "UpdateExpression": "SET archiveStatus = :pending",
                "ConditionExpression": "archiveAttempt = :att AND archiveWorkerId = :wid",
                "ExpressionAttributeValues": to_item(
                    {":pending": "RETRY_PENDING", ":att": attempt_num, ":wid": worker_id}
                ),
            },
        )
        return {"status": "SIMULATED_PARTIAL_CRASH", "attempt": attempt_num, "writtenParticipants": len(partial_p)}

    # Controlled concurrency on nimbus-participants (single matchId partition + LeaderboardByScore GSI)
    part_stats = batch_write_with_retry(
        "nimbus-participants", participant_items, caller, max_concurrency=participant_concurrency
    )
    # Higher concurrency safe on nimbus-answers (500 distinct matchId#participantId partitions)
    ans_stats = batch_write_with_retry(
        "nimbus-answers", answer_items, caller, max_concurrency=answer_concurrency
    )

    finalize_archive_manifest(caller, match_id, attempt_num, worker_id, summary["completedAt"])
    return {
        "status": "ARCHIVED",
        "attempt": attempt_num,
        "archiveDigest": archive_digest,
        "snapshotStats": snap_stats,
        "participantStats": part_stats,
        "answerStats": ans_stats,
        "batchWriteCalls": snap_stats["batchesSent"] + part_stats["batchesSent"] + ans_stats["batchesSent"],
    }


def query_leaderboard_with_shared_ranks(
    caller: Callable[[str, Dict[str, Any]], Dict[str, Any]],
    match_id: str,
    page_limit: int = 50,
) -> Dict[str, Any]:
    """
    Paginates LeaderboardByScore and assigns shared ranks strictly by
    (scoreMilli, totalAnswerTimeMs), independent of participantId.
    """
    items: List[Dict[str, Any]] = []
    lek = None
    pages = 0
    non_empty_pages = 0
    last_score = None
    last_time = None
    last_rank = 0
    seen_total = 0

    while True:
        q_req: Dict[str, Any] = {
            "TableName": "nimbus-participants",
            "IndexName": "LeaderboardByScore",
            "KeyConditionExpression": "matchId = :m",
            "ExpressionAttributeValues": to_item({":m": match_id}),
            "Limit": page_limit,
            "ScanIndexForward": True,
        }
        if lek:
            q_req["ExclusiveStartKey"] = lek
        resp = caller("Query", q_req)
        pages += 1
        if resp["Items"]:
            non_empty_pages += 1
        for raw_item in resp["Items"]:
            doc = from_item(raw_item)
            seen_total += 1
            if doc["scoreMilli"] == last_score and doc["totalAnswerTimeMs"] == last_time:
                rank = last_rank
            else:
                rank = seen_total
                last_score = doc["scoreMilli"]
                last_time = doc["totalAnswerTimeMs"]
                last_rank = rank
            doc["rank"] = rank
            items.append(doc)
        lek = resp.get("LastEvaluatedKey")
        if not lek:
            break

    return {"pages": pages, "nonEmptyPages": non_empty_pages, "items": items}


def project_for_caller(
    summary: Dict[str, Any],
    questions: List[Dict[str, Any]],
    participant: Dict[str, Any],
    answers: List[Dict[str, Any]],
    role: str,
    requester_participant_id: Optional[str] = None,
) -> Dict[str, Any]:
    if role == "ADMIN":
        return {
            "summary": summary,
            "questions": questions,
            "participant": participant,
            "answers": answers,
        }
    if requester_participant_id != participant["participantId"]:
        raise PermissionError("FORBIDDEN: cross-participant inspection denied")

    policy = summary["resultRevealPolicy"]
    published = summary["resultsPublished"]
    can_reveal_answers = policy == "IMMEDIATE" or (
        policy in ("AFTER_MATCH_END", "AFTER_ADMIN_PUBLISH") and published
    )
    can_reveal_score = (policy == "SCORE_ONLY" and published) or can_reveal_answers

    safe_questions = []
    for q in questions:
        q_dto = {
            "questionId": q["questionId"],
            "orderIndex": q["orderIndex"],
            "prompt": q["prompt"],
            "options": q["options"],
            "timeLimitSec": q["timeLimitSec"],
            "basePoints": q["basePoints"],
        }
        if can_reveal_answers:
            q_dto["correctOptionId"] = q["correctOptionId"]
            q_dto["explanation"] = q["explanation"]
        safe_questions.append(q_dto)

    safe_answers = []
    if can_reveal_score:
        for a in answers:
            a_dto = {
                "questionId": a["questionId"],
                "questionOrder": a["questionOrder"],
                "selectedOptionId": a["selectedOptionId"],
                "answerDurationMs": a["answerDurationMs"],
            }
            if can_reveal_answers:
                a_dto["isCorrect"] = a["isCorrect"]
                a_dto["scoreDeltaMilli"] = a["scoreDeltaMilli"]
            safe_answers.append(a_dto)

    return {
        "resultsPublished": published,
        "resultRevealPolicy": policy,
        "questions": safe_questions,
        "participant": {
            "participantId": participant["participantId"],
            "displayName": participant["displayName"],
            "studentId": participant.get("studentId"),
            "scoreMilli": participant["scoreMilli"] if can_reveal_score else None,
            "totalAnswerTimeMs": participant["totalAnswerTimeMs"] if can_reveal_score else None,
        },
        "answers": safe_answers,
        "answersBlockedReason": None if can_reveal_answers else "ANSWERS_HIDDEN_BY_POLICY",
    }
