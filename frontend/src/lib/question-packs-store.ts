import type { LocalQuestionPack, MatchQuestionInput } from '../contracts/api';

export const PACKS_STORAGE_KEY = 'nimbus.question-packs.v1';
export const DRAFT_STORAGE_KEY = 'nimbus.question-pack-draft.v1';

export const STARTER_QUESTIONS: readonly MatchQuestionInput[] = [
  {
    questionId: 'nimbus_q_001',
    orderIndex: 0,
    prompt: 'Which HTTP status code indicates that a resource was successfully created?',
    options: [
      { optionId: 'a', label: '200 OK' },
      { optionId: 'b', label: '201 Created' },
      { optionId: 'c', label: '204 No Content' },
      { optionId: 'd', label: '409 Conflict' },
    ],
    correctOptionId: 'b',
    explanation: '201 Created confirms that the request succeeded and created a new resource.',
    timeLimitSec: 60,
    basePoints: 500,
  },
  {
    questionId: 'nimbus_q_002',
    orderIndex: 1,
    prompt: 'In distributed systems, what does an idempotency key guarantee on retried requests?',
    options: [
      { optionId: 'a', label: 'Lower network latency' },
      { optionId: 'b', label: 'Automatic database sharding' },
      { optionId: 'c', label: 'Duplicate retries do not apply the same mutation twice' },
      { optionId: 'd', label: 'End-to-end TLS encryption' },
    ],
    correctOptionId: 'c',
    explanation: 'Idempotency keys prevent duplicate side effects when mobile or campus networks retry requests.',
    timeLimitSec: 60,
    basePoints: 500,
  },
  {
    questionId: 'nimbus_q_003',
    orderIndex: 2,
    prompt: 'Which data structure gives O(1) average time complexity for key-value lookups?',
    options: [
      { optionId: 'a', label: 'Linked list' },
      { optionId: 'b', label: 'Hash table' },
      { optionId: 'c', label: 'Binary search tree' },
      { optionId: 'd', label: 'Stack' },
    ],
    correctOptionId: 'b',
    explanation: 'Hash tables compute bucket offsets directly from keys for constant-time average lookup.',
    timeLimitSec: 60,
    basePoints: 500,
  },
  {
    questionId: 'nimbus_q_004',
    orderIndex: 3,
    prompt: 'Why should live competition timers be calculated from server deadlines rather than browser clocks?',
    options: [
      { optionId: 'a', label: 'Browser clocks can drift or be modified by clients' },
      { optionId: 'b', label: 'JavaScript cannot measure milliseconds' },
      { optionId: 'c', label: 'Servers cannot send timestamps over WebSockets' },
      { optionId: 'd', label: 'Browsers pause timers on desktop monitors' },
    ],
    correctOptionId: 'a',
    explanation: 'Server-authoritative deadlines keep scoring fair across devices with skewed local clocks.',
    timeLimitSec: 60,
    basePoints: 500,
  },
];

export function readStoredQuestionPacks(): LocalQuestionPack[] {
  try {
    const raw = window.localStorage.getItem(PACKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LocalQuestionPack[]) : [];
  } catch {
    return [];
  }
}

export function writeStoredQuestionPacks(packs: readonly LocalQuestionPack[]): void {
  window.localStorage.setItem(PACKS_STORAGE_KEY, JSON.stringify(packs));
}
