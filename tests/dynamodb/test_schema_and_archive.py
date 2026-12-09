"""
Automated schema, archive retry, fencing, chunking, pagination, Tug of War,
and privacy tests executed against DynamoDB Local using fake data only.

Note: DynamoDB Local validates API/key/GSI/condition semantics, NOT AWS
distributed storage partitioning, network RTT, or production throttling limits.
"""

from concurrent.futures import ThreadPoolExecutor
import json
import os
import subprocess
import sys
import time
import unittest
from pathlib import Path
from typing import Any, Dict, List

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fixtures.fake_match_fixtures import (
    build_500_quiz_fixture,
    load_tug_fixtures,
    make_fake_answers,
    make_fake_questions,
)
from harness import (
    MAX_DYNAMO_ITEM_BYTES,
    DynamoClient,
    DynamoError,
    archive_match,
    chunk_answers,
    chunk_questions,
    claim_archive_manifest,
    create_nimbus_tables,
    estimate_ddb_item_bytes,
    finalize_archive_manifest,
    from_item,
    project_for_caller,
    query_leaderboard_with_shared_ranks,
    to_item,
    validate_safe_id,
)

DDB_JAR = os.environ.get("DYNAMODB_LOCAL_JAR", "/tmp/dynamodb-local-model-validation/DynamoDBLocal.jar")
DDB_LIB = os.environ.get("DYNAMODB_LOCAL_LIB", "/tmp/dynamodb-local-model-validation/DynamoDBLocal_lib")
DDB_PORT = int(os.environ.get("DYNAMODB_LOCAL_PORT", "18007"))


class NimbusDynamoModelTestSuite(unittest.TestCase):
    proc: subprocess.Popen
    client: DynamoClient
    log_fh: Any

    @classmethod
    def setUpClass(cls) -> None:
        if not Path(DDB_JAR).exists():
            raise RuntimeError(f"DynamoDBLocal.jar not found at {DDB_JAR}; see tests/dynamodb/README.md")
        cls.log_fh = open("/tmp/ddb-local-unittest.log", "w")
        cls.proc = subprocess.Popen(
            [
                "java",
                f"-Djava.library.path={DDB_LIB}",
                "-jar",
                DDB_JAR,
                "-inMemory",
                "-port",
                str(DDB_PORT),
                "-sharedDb",
            ],
            cwd="/tmp",
            stdout=cls.log_fh,
            stderr=subprocess.STDOUT,
        )
        cls.client = DynamoClient(f"http://127.0.0.1:{DDB_PORT}")
        for _ in range(40):
            try:
                cls.client.call("ListTables", {})
                break
            except Exception:
                time.sleep(0.2)
        else:
            raise RuntimeError("DynamoDB Local failed to start")

        create_nimbus_tables(cls.client.call)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            cls.proc.kill()
        cls.log_fh.close()

    def test_01_collision_safe_and_deterministic_chunk_ids(self) -> None:
        with self.assertRaises(ValueError):
            validate_safe_id("m_bad#id", "matchId")
        with self.assertRaises(ValueError):
            validate_safe_id("p_bad#id", "participantId")

        qs = make_fake_questions(120, pad_bytes=2500)
        c1 = chunk_questions("m_det_001", qs)
        c2 = chunk_questions("m_det_001", list(reversed(qs)))
        self.assertGreaterEqual(len(c1), 2)
        self.assertEqual([x["recordType"] for x in c1], [x["recordType"] for x in c2])
        self.assertEqual([x["chunkDigest"] for x in c1], [x["chunkDigest"] for x in c2])
        self.assertEqual(c1[0]["recordType"], "SNAPSHOT#000000")

        ans = make_fake_answers(450, pad_bytes=750)
        a1 = chunk_answers("m_det_001", "p_det_001", "2026-12-10T09:00:00.000Z", ans)
        a2 = chunk_answers("m_det_001", "p_det_001", "2026-12-10T09:00:00.000Z", list(reversed(ans)))
        self.assertGreaterEqual(len(a1), 3)
        self.assertEqual([x["chunkKey"] for x in a1], [x["chunkKey"] for x in a2])
        self.assertEqual([x["chunkDigest"] for x in a1], [x["chunkDigest"] for x in a2])
        self.assertEqual(a1[0]["chunkKey"], "CHUNK#000000")

    def test_02_500_participants_500_bundles_and_shared_rank_independence(self) -> None:
        summary, questions, participants, answers_by_pid = build_500_quiz_fixture("m_quiz_500")
        res = archive_match(self.client.call, summary, questions, participants, answers_by_pid)
        self.assertEqual(res["status"], "ARCHIVED")

        lb = query_leaderboard_with_shared_ranks(self.client.call, "m_quiz_500", page_limit=50)
        self.assertEqual(lb["nonEmptyPages"], 10)
        self.assertEqual(len(lb["items"]), 500)
        for item in lb["items"]:
            self.assertNotIn("studentId", item)
            self.assertNotIn("visibilityChangeCount", item)

        # Shared rank: p_0003 & p_0004 share rank 3, next is rank 5
        self.assertEqual(lb["items"][2]["rank"], 3)
        self.assertEqual(lb["items"][3]["rank"], 3)
        self.assertEqual(lb["items"][4]["rank"], 5)
        # Cross-page boundary tie at index 49 & 50
        self.assertEqual(lb["items"][49]["rank"], 50)
        self.assertEqual(lb["items"][50]["rank"], 50)
        self.assertEqual(lb["items"][51]["rank"], 52)
        # Negative Custom Mode score appears last
        self.assertEqual(lb["items"][499]["scoreMilli"], -250000)

        # Verify shared rank is independent of participantId ordering
        s2, q2, p2, a2 = build_500_quiz_fixture("m_quiz_500_rev", reverse_tie_ids=True)
        res2 = archive_match(self.client.call, s2, q2, p2, a2)
        self.assertEqual(res2["status"], "ARCHIVED")
        lb2 = query_leaderboard_with_shared_ranks(self.client.call, "m_quiz_500_rev", page_limit=50)
        self.assertEqual(lb2["items"][2]["participantId"], "p_aaaa_tie_b")
        self.assertEqual(lb2["items"][3]["participantId"], "p_zzzz_tie_a")
        self.assertEqual(lb2["items"][2]["rank"], 3)
        self.assertEqual(lb2["items"][3]["rank"], 3)

    def test_03_partial_batchwrite_unprocessed_and_throttle_retry(self) -> None:
        state = {"calls": 0}

        def flaky_call(target: str, payload: Dict[str, Any]) -> Dict[str, Any]:
            if target == "BatchWriteItem":
                state["calls"] += 1
                c = state["calls"]
                req_map = payload["RequestItems"]
                tname = next(iter(req_map.keys()))
                batch = req_map[tname]
                if c == 2:
                    raise DynamoError("ProvisionedThroughputExceededException", "Simulated throttle")
                if c in (3, 5) and len(batch) > 6:
                    self.client.call(target, {"RequestItems": {tname: batch[:-6]}})
                    return {"UnprocessedItems": {tname: batch[-6:]}}
            return self.client.call(target, payload)

        qs = make_fake_questions(10)
        ps = [
            {
                "matchId": "m_partial_001",
                "participantId": f"pr_{i:03d}",
                "displayName": f"Retry {i:03d}",
                "studentId": f"{9100000 + i}",
                "scoreMilli": 100000 - i * 100,
                "totalAnswerTimeMs": 10000 + i,
                "correctCount": 10,
                "wrongCount": 0,
                "unansweredCount": 0,
                "joinedAt": "2026-12-10T10:00:00.000Z",
                "finishedAt": "2026-12-10T10:15:00.000Z",
                "matchCompletedAt": "2026-12-10T10:15:10.000Z",
            }
            for i in range(1, 101)
        ]
        ans = {p["participantId"]: make_fake_answers(10) for p in ps}
        summary = {
            "matchId": "m_partial_001",
            "title": "Partial Retry Test",
            "gameType": "LIVE_QUIZ",
            "mode": "CUSTOM",
            "resultRevealPolicy": "IMMEDIATE",
            "resultsPublished": True,
            "publishedVersion": 1,
            "questionCount": 10,
            "createdByAdminId": "admin_fake_01",
            "createdAt": "2026-12-10T10:00:00.000Z",
            "completedAt": "2026-12-10T10:15:10.000Z",
        }
        res = archive_match(flaky_call, summary, qs, ps, ans, participant_concurrency=1, answer_concurrency=1)
        self.assertEqual(res["status"], "ARCHIVED")
        self.assertGreaterEqual(res["participantStats"]["unprocessedRetriedItems"], 6)
        q = self.client.call(
            "Query",
            {
                "TableName": "nimbus-participants",
                "KeyConditionExpression": "matchId = :m",
                "ExpressionAttributeValues": to_item({":m": "m_partial_001"}),
                "Select": "COUNT",
            },
        )
        self.assertEqual(q["Count"], 100)

    def test_04_archive_manifest_fencing_concurrent_and_stale_retries(self) -> None:
        base_summary = {
            "matchId": "m_fence_race",
            "title": "Fence Race Test",
            "gameType": "LIVE_QUIZ",
            "mode": "COMPETITION",
            "resultRevealPolicy": "AFTER_MATCH_END",
            "resultsPublished": True,
            "publishedVersion": 1,
            "questionCount": 5,
            "createdByAdminId": "admin_fake_01",
            "createdAt": "2026-12-10T11:00:00.000Z",
            "completedAt": "2026-12-10T11:10:00.000Z",
        }

        # Concurrent claim race: only one worker may win attempt=1
        def try_claim(wid: str) -> str:
            try:
                c = claim_archive_manifest(
                    self.client.call, base_summary, 1, 10, 10, "digest_abc", wid, now_epoch_ms=1000
                )
                return f"WIN:{c['attempt']}"
            except DynamoError as err:
                return f"ERR:{err.code}"

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(try_claim, ["worker_A", "worker_B"]))
        self.assertEqual(outcomes.count("WIN:1"), 1)
        self.assertEqual(outcomes.count("ERR:ConditionalCheckFailedException"), 1)

        winner = "worker_A" if outcomes[0] == "WIN:1" else "worker_B"
        loser = "worker_B" if winner == "worker_A" else "worker_A"

        # Active lease prevents takeover before lease expiry (now=5000 < 31000)
        with self.assertRaises(DynamoError) as ctx_lease:
            claim_archive_manifest(
                self.client.call, base_summary, 1, 10, 10, "digest_abc", loser, now_epoch_ms=5000
            )
        self.assertEqual(ctx_lease.exception.code, "ConditionalCheckFailedException")

        # After lease expires (now=40000 > 31000), retry worker takes over as attempt=2
        takeover = claim_archive_manifest(
            self.client.call, base_summary, 1, 10, 10, "digest_abc", loser, now_epoch_ms=40000
        )
        self.assertEqual(takeover, {"claimed": True, "attempt": 2})

        # Stale worker (attempt=1) MUST be rejected if it tries to finalize late!
        with self.assertRaises(DynamoError) as ctx_stale:
            finalize_archive_manifest(
                self.client.call, "m_fence_race", 1, winner, base_summary["completedAt"]
            )
        self.assertEqual(ctx_stale.exception.code, "ConditionalCheckFailedException")

        # Different digest MUST be rejected on resume
        with self.assertRaises(DynamoError) as ctx_digest:
            claim_archive_manifest(
                self.client.call, base_summary, 1, 10, 10, "digest_WRONG", loser, now_epoch_ms=90000
            )
        self.assertEqual(ctx_digest.exception.code, "ConditionalCheckFailedException")

        # Valid worker (attempt=2) finalizes cleanly
        finalize_archive_manifest(
            self.client.call, "m_fence_race", 2, loser, base_summary["completedAt"]
        )

        # Duplicate claim after COMPLETED short-circuits cleanly
        dup = claim_archive_manifest(
            self.client.call, base_summary, 1, 10, 10, "digest_abc", "worker_C", now_epoch_ms=100000
        )
        self.assertFalse(dup["claimed"])
        self.assertEqual(dup["reason"], "ALREADY_COMPLETED")

    def test_05_crash_recovery_and_tug_of_war_tie_break_outcomes(self) -> None:
        tug_matches = load_tug_fixtures()
        qs = make_fake_questions(4)
        for tm in tug_matches:
            mid = tm["matchId"]
            ps = [
                {
                    "matchId": mid,
                    "participantId": f"{mid}_a1",
                    "displayName": "Team A1",
                    "studentId": "9400001",
                    "teamId": "A",
                    "scoreMilli": tm["tugOfWarOutcome"]["teams"]["A"]["scoreMilli"] // 2,
                    "totalAnswerTimeMs": tm["tugOfWarOutcome"]["teams"]["A"]["totalAnswerTimeMs"] // 2,
                    "correctCount": 2,
                    "wrongCount": 2,
                    "unansweredCount": 0,
                    "joinedAt": tm["createdAt"],
                    "finishedAt": tm["completedAt"],
                    "matchCompletedAt": tm["completedAt"],
                },
                {
                    "matchId": mid,
                    "participantId": f"{mid}_b1",
                    "displayName": "Team B1",
                    "studentId": "9400002",
                    "teamId": "B",
                    "scoreMilli": tm["tugOfWarOutcome"]["teams"]["B"]["scoreMilli"] // 2,
                    "totalAnswerTimeMs": tm["tugOfWarOutcome"]["teams"]["B"]["totalAnswerTimeMs"] // 2,
                    "correctCount": 2,
                    "wrongCount": 2,
                    "unansweredCount": 0,
                    "joinedAt": tm["createdAt"],
                    "finishedAt": tm["completedAt"],
                    "matchCompletedAt": tm["completedAt"],
                },
            ]
            ans = {p["participantId"]: make_fake_answers(4) for p in ps}
            res = archive_match(self.client.call, tm, qs, ps, ans)
            self.assertEqual(res["status"], "ARCHIVED")
            stored = from_item(
                self.client.call(
                    "GetItem",
                    {"TableName": "nimbus-matches", "Key": to_item({"matchId": mid, "recordType": "SUMMARY"})},
                )["Item"]
            )
            self.assertEqual(stored["tugOfWarOutcome"], tm["tugOfWarOutcome"])

        # Crash recovery mid-archive
        crash_sum = {
            "matchId": "m_crash_rec_001",
            "title": "Crash Recovery Match",
            "gameType": "LIVE_QUIZ",
            "mode": "COMPETITION",
            "resultRevealPolicy": "AFTER_MATCH_END",
            "resultsPublished": True,
            "publishedVersion": 1,
            "questionCount": 5,
            "createdByAdminId": "admin_fake_01",
            "createdAt": "2026-12-10T11:30:00.000Z",
            "completedAt": "2026-12-10T11:40:00.000Z",
        }
        p_30 = [
            {
                "matchId": "m_crash_rec_001",
                "participantId": f"pcr_{i:02d}",
                "displayName": f"Crash {i:02d}",
                "studentId": f"{9500000 + i}",
                "scoreMilli": 10000 - i * 10,
                "totalAnswerTimeMs": 3000 + i,
                "correctCount": 3,
                "wrongCount": 2,
                "unansweredCount": 0,
                "joinedAt": crash_sum["createdAt"],
                "finishedAt": crash_sum["completedAt"],
                "matchCompletedAt": crash_sum["completedAt"],
            }
            for i in range(1, 31)
        ]
        a_30 = {p["participantId"]: make_fake_answers(5) for p in p_30}
        crash_res = archive_match(
            self.client.call, crash_sum, make_fake_questions(5), p_30, a_30, simulate_crash_after_n_participants=12
        )
        self.assertEqual(crash_res["status"], "SIMULATED_PARTIAL_CRASH")
        rec_res = archive_match(self.client.call, crash_sum, make_fake_questions(5), p_30, a_30)
        self.assertEqual(rec_res["status"], "ARCHIVED")
        self.assertEqual(rec_res["attempt"], 2)

    def test_06_ap7_recent_matches_sparse_gsi_and_ap8_large_chunking_export(self) -> None:
        large_q = make_fake_questions(250, pad_bytes=2500)
        large_a = make_fake_answers(600, pad_bytes=750)
        self.assertGreater(len(json.dumps(large_q).encode("utf-8")), MAX_DYNAMO_ITEM_BYTES)
        self.assertGreater(len(json.dumps(large_a).encode("utf-8")), MAX_DYNAMO_ITEM_BYTES)

        sum_large = {
            "matchId": "m_large_001",
            "title": "Large Snapshot & Answer Match",
            "gameType": "LIVE_QUIZ",
            "mode": "CUSTOM",
            "resultRevealPolicy": "AFTER_ADMIN_PUBLISH",
            "resultsPublished": False,
            "publishedVersion": 0,
            "questionCount": 250,
            "createdByAdminId": "admin_fake_01",
            "createdAt": "2026-12-10T12:00:00.000Z",
            "completedAt": "2026-12-10T12:45:00.000Z",
        }
        p_mega = {
            "matchId": "m_large_001",
            "participantId": "p_mega",
            "displayName": "Mega Student",
            "studentId": "9600001",
            "scoreMilli": 2000000,
            "totalAnswerTimeMs": 120000,
            "correctCount": 400,
            "wrongCount": 200,
            "unansweredCount": 0,
            "joinedAt": sum_large["createdAt"],
            "finishedAt": sum_large["completedAt"],
            "matchCompletedAt": sum_large["completedAt"],
        }
        res_large = archive_match(self.client.call, sum_large, large_q, [p_mega], {"p_mega": large_a})
        self.assertEqual(res_large["status"], "ARCHIVED")

        # AP8a: Snapshot chunks < 400 KB and reassembled identically
        snap_resp = self.client.call(
            "Query",
            {
                "TableName": "nimbus-matches",
                "KeyConditionExpression": "matchId = :m AND begins_with(recordType, :pref)",
                "ExpressionAttributeValues": to_item({":m": "m_large_001", ":pref": "SNAPSHOT#"}),
            },
        )
        snaps = [from_item(it) for it in snap_resp["Items"]]
        self.assertGreaterEqual(len(snaps), 3)
        for s in snaps:
            self.assertLess(estimate_ddb_item_bytes(s), MAX_DYNAMO_ITEM_BYTES)
        self.assertEqual([q for s in snaps for q in s["questions"]], large_q)

        # AP8c: Answer chunks < 400 KB and reassembled identically
        ans_resp = self.client.call(
            "Query",
            {
                "TableName": "nimbus-answers",
                "KeyConditionExpression": "matchParticipantKey = :k",
                "ExpressionAttributeValues": to_item({":k": "m_large_001#p_mega"}),
            },
        )
        ans_docs = [from_item(it) for it in ans_resp["Items"]]
        self.assertGreaterEqual(len(ans_docs), 3)
        for ad in ans_docs:
            self.assertLess(estimate_ddb_item_bytes(ad), MAX_DYNAMO_ITEM_BYTES)
        self.assertEqual([a for ad in ans_docs for a in ad["answers"]], large_a)

        # AP7: Sparse MatchesByCompletedAt descending pagination (zero SNAPSHOT items)
        summaries: List[Dict[str, Any]] = []
        lek = None
        while True:
            req: Dict[str, Any] = {
                "TableName": "nimbus-matches",
                "IndexName": "MatchesByCompletedAt",
                "KeyConditionExpression": "archiveScope = :s",
                "ExpressionAttributeValues": to_item({":s": "MATCH_SUMMARY"}),
                "ScanIndexForward": False,
                "Limit": 3,
            }
            if lek:
                req["ExclusiveStartKey"] = lek
            r = self.client.call("Query", req)
            for it in r["Items"]:
                doc = from_item(it)
                self.assertEqual(doc["recordType"], "SUMMARY")
                summaries.append(doc)
            lek = r.get("LastEvaluatedKey")
            if not lek:
                break
        self.assertGreaterEqual(len(summaries), 6)
        self.assertEqual(summaries[0]["matchId"], "m_large_001")

    def test_07_privacy_and_result_reveal_policy(self) -> None:
        summary_hidden = {
            "matchId": "m_priv_001",
            "resultRevealPolicy": "AFTER_ADMIN_PUBLISH",
            "resultsPublished": False,
        }
        qs = make_fake_questions(3)
        ans = make_fake_answers(3)
        p = {"participantId": "p_priv_1", "displayName": "Alice", "studentId": "9700001", "scoreMilli": 1000, "totalAnswerTimeMs": 3000}

        hidden_view = project_for_caller(summary_hidden, qs, p, ans, "STUDENT", "p_priv_1")
        self.assertTrue(all("correctOptionId" not in q and "explanation" not in q for q in hidden_view["questions"]))
        self.assertEqual(hidden_view["answers"], [])
        self.assertEqual(hidden_view["answersBlockedReason"], "ANSWERS_HIDDEN_BY_POLICY")

        with self.assertRaises(PermissionError):
            project_for_caller(summary_hidden, qs, p, ans, "STUDENT", "p_priv_other")

        score_only = {"matchId": "m_priv_001", "resultRevealPolicy": "SCORE_ONLY", "resultsPublished": True}
        so_view = project_for_caller(score_only, qs, p, ans, "STUDENT", "p_priv_1")
        self.assertEqual(so_view["participant"]["scoreMilli"], 1000)
        self.assertTrue(all("correctOptionId" not in q for q in so_view["questions"]))
        self.assertTrue(all("isCorrect" not in a for a in so_view["answers"]))

        published = {"matchId": "m_priv_001", "resultRevealPolicy": "AFTER_ADMIN_PUBLISH", "resultsPublished": True}
        pub_view = project_for_caller(published, qs, p, ans, "STUDENT", "p_priv_1")
        self.assertIn("correctOptionId", pub_view["questions"][0])
        self.assertIn("isCorrect", pub_view["answers"][0])


if __name__ == "__main__":
    unittest.main(verbosity=2)
