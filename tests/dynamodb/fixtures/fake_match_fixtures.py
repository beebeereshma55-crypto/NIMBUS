"""Synthetic fake-data generators for NIMBUS DynamoDB Local validation."""

import json
from pathlib import Path
from typing import Any, Dict, List, Tuple

FIXTURE_JSON_PATH = Path(__file__).resolve().parent / "tug_and_quiz_sample.json"


def load_tug_fixtures() -> List[Dict[str, Any]]:
    with FIXTURE_JSON_PATH.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    return data["tugOfWarMatches"]


def make_fake_questions(count: int, pad_bytes: int = 0) -> List[Dict[str, Any]]:
    pad = ("x" * pad_bytes) if pad_bytes > 0 else ""
    out: List[Dict[str, Any]] = []
    for i in range(count):
        out.append(
            {
                "questionId": f"q_{i+1:04d}",
                "orderIndex": i,
                "prompt": f"Fake Question {i+1}: Select asymptotic bound. {pad}".strip(),
                "options": [
                    {"id": "A", "text": "O(1)"},
                    {"id": "B", "text": "O(log n)"},
                    {"id": "C", "text": "O(n)"},
                    {"id": "D", "text": "O(n log n)"},
                ],
                "correctOptionId": "B",
                "explanation": f"Fake explanation for question {i+1}.",
                "timeLimitSec": 60,
                "basePoints": 500,
            }
        )
    return out


def make_fake_answers(q_count: int, pad_bytes: int = 0) -> List[Dict[str, Any]]:
    pad = ("y" * pad_bytes) if pad_bytes > 0 else ""
    out: List[Dict[str, Any]] = []
    for i in range(q_count):
        correct = (i % 3) != 0
        out.append(
            {
                "questionId": f"q_{i+1:04d}",
                "questionOrder": i,
                "selectedOptionId": "B" if correct else "A",
                "isCorrect": correct,
                "answerDurationMs": 1200 + (i * 17) % 4000,
                "scoreDeltaMilli": 525000 if correct else 0,
                "submittedAt": f"2026-12-10T09:00:{i%60:02d}.000Z",
                "idempotencyKey": f"idem_{i+1:04d}_{pad}" if pad else f"idem_{i+1:04d}",
            }
        )
    return out


def build_500_quiz_fixture(
    match_id: str = "m_quiz_500",
    completed_at: str = "2026-12-10T09:30:00.000Z",
    reverse_tie_ids: bool = False,
) -> Tuple[Dict[str, Any], List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, List[Dict[str, Any]]]]:
    questions = make_fake_questions(30)
    summary = {
        "matchId": match_id,
        "title": "Fake 500-Player Live Quiz",
        "gameType": "LIVE_QUIZ",
        "mode": "COMPETITION",
        "resultRevealPolicy": "AFTER_ADMIN_PUBLISH",
        "resultsPublished": False,
        "publishedVersion": 0,
        "questionCount": 30,
        "createdByAdminId": "admin_fake_01",
        "createdAt": "2026-12-10T08:50:00.000Z",
        "completedAt": completed_at,
    }

    participants: List[Dict[str, Any]] = []
    answers_by_pid: Dict[str, List[Dict[str, Any]]] = {}
    for idx in range(1, 501):
        if reverse_tie_ids and idx == 3:
            pid = "p_zzzz_tie_a"
        elif reverse_tie_ids and idx == 4:
            pid = "p_aaaa_tie_b"
        else:
            pid = f"p_{idx:04d}"

        if idx == 1:
            score, time_ms = 1500000, 12000
        elif idx == 2:
            score, time_ms = 1500000, 15000
        elif idx in (3, 4):
            score, time_ms = 1400000, 18000
        elif idx in (50, 51):
            score, time_ms = 1290000, 25000
        elif idx == 500:
            score, time_ms = -250000, 50000
        elif idx < 50:
            score = 1390000 - idx * 2000
            time_ms = 20000 + (idx * 37)
        else:
            score = 1288000 - (idx - 52) * 2000
            time_ms = 20000 + (idx * 37)

        participants.append(
            {
                "matchId": match_id,
                "participantId": pid,
                "displayName": f"Fake Student {idx:03d}",
                "studentId": f"{9000000 + idx}",
                "scoreMilli": score,
                "totalAnswerTimeMs": time_ms,
                "correctCount": 20,
                "wrongCount": 10,
                "unansweredCount": 0,
                "visibilityChangeCount": idx % 3,
                "joinedAt": "2026-12-10T08:55:00.000Z",
                "finishedAt": "2026-12-10T09:29:50.000Z",
                "matchCompletedAt": completed_at,
            }
        )
        answers_by_pid[pid] = make_fake_answers(30)

    return summary, questions, participants, answers_by_pid
