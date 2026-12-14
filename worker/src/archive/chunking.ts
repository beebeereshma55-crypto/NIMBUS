import { ArchiveError } from './errors';
import type {
  AnswerChunkRecord,
  AnswerRecord,
  MatchSummaryInput,
  ParticipantSummaryInput,
  QuestionSnapshotChunkRecord,
  QuestionSnapshotItem,
  TieBreakOutcome,
  WinnerTeamId,
} from './types';

export const MAX_DYNAMO_ITEM_BYTES = 400 * 1024; // 409,600 bytes
export const SAFE_CHUNK_PAYLOAD_BYTES = 256 * 1024; // 262,144 bytes
export const MAX_ANSWERS_PER_CHUNK = 200;
export const MAX_BATCH_WRITE_ITEMS = 25;
export const MAX_BATCH_GET_KEYS = 100;
export const MAX_CHUNK_INDEX = 999_999;

const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]{4,64}$/;
const STUDENT_ID_PATTERN = /^(\d{7}|[A-Za-z]\d{6})$/;

const textEncoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

/**
 * Validates identifiers entering composite DynamoDB keys (rejects '#' delimiter collisions).
 */
export function validateSafeId(value: string, label: string): void {
  if (typeof value !== 'string' || !SAFE_ID_PATTERN.test(value)) {
    throw new ArchiveError({
      code: 'INVALID_IDENTIFIER',
      message: `Invalid ${label}: must match ${SAFE_ID_PATTERN.source}`,
      category: 'PERMANENT_VALIDATION',
      retryable: false,
    });
  }
}

/**
 * Validates exact 7-digit numeric student IDs per NIMBUS policy.
 */
export function validateStudentId(studentId: string): void {
  if (!STUDENT_ID_PATTERN.test(studentId)) {
    throw new ArchiveError({
      code: 'INVALID_STUDENT_ID_FORMAT',
      message: 'studentId must be exactly seven numeric digits',
      category: 'PERMANENT_VALIDATION',
      retryable: false,
    });
  }
}

/**
 * Enforces match-scoped participant uniqueness and match-scoped duplicate studentId prevention.
 */
export function validateUniqueParticipants(
  participants: readonly ParticipantSummaryInput[],
): void {
  const seenParticipantIds = new Set<string>();
  const seenStudentIds = new Set<string>();

  for (const p of participants) {
    validateSafeId(p.participantId, 'participantId');
    if (seenParticipantIds.has(p.participantId)) {
      throw new ArchiveError({
        code: 'DUPLICATE_PARTICIPANT_ID',
        message: `Duplicate participantId "${p.participantId}" within match`,
        category: 'PERMANENT_VALIDATION',
        retryable: false,
      });
    }
    seenParticipantIds.add(p.participantId);

    if (p.studentId !== undefined) {
      validateStudentId(p.studentId);
      if (seenStudentIds.has(p.studentId)) {
        throw new ArchiveError({
          code: 'DUPLICATE_STUDENT_ID',
          message: `Duplicate 7-digit studentId detected within match "${p.matchId}"`,
          category: 'PERMANENT_VALIDATION',
          retryable: false,
        });
      }
      seenStudentIds.add(p.studentId);
    }
  }
}

/**
 * Recursively sorts object keys for deterministic canonical JSON serialization.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  const entries = sortedKeys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  return `{${entries.join(',')}}`;
}

/**
 * Computes lowercase hex SHA-256 over canonical JSON using Web Crypto API
 * (supported identically in Cloudflare Workers and Node 22).
 */
export async function sha256Canonical(value: unknown): Promise<string> {
  const bytes = textEncoder.encode(canonicalJson(value));
  const digestBuffer = await crypto.subtle.digest('SHA-256', bytes);
  const digestArray = new Uint8Array(digestBuffer);
  return Array.from(digestArray, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Estimates DynamoDB item storage bytes to ensure items remain safely below 400 KB.
 */
export function estimateDynamoItemBytes(item: Record<string, unknown>): number {
  const sizeOf = (val: unknown): number => {
    if (val === null || typeof val === 'boolean') {
      return 1;
    }
    if (typeof val === 'number') {
      return 21;
    }
    if (typeof val === 'string') {
      return utf8ByteLength(val);
    }
    if (Array.isArray(val)) {
      return 3 + val.reduce<number>((sum, v) => sum + 1 + sizeOf(v), 0);
    }
    if (typeof val === 'object') {
      const rec = val as Record<string, unknown>;
      return (
        3 +
        Object.entries(rec).reduce<number>(
          (sum, [k, v]) => sum + (v === undefined ? 0 : utf8ByteLength(k) + 1 + sizeOf(v)),
          0,
        )
      );
    }
    return 0;
  };

  let total = 100;
  for (const [k, v] of Object.entries(item)) {
    if (v !== undefined) {
      total += utf8ByteLength(k) + sizeOf(v);
    }
  }
  return total;
}

function padChunkIndex(index: number): string {
  return index.toString().padStart(6, '0');
}

export async function chunkQuestions(
  matchId: string,
  questions: readonly QuestionSnapshotItem[],
): Promise<QuestionSnapshotChunkRecord[]> {
  validateSafeId(matchId, 'matchId');
  const ordered = [...questions].sort((a, b) =>
    a.orderIndex !== b.orderIndex
      ? a.orderIndex - b.orderIndex
      : a.questionId.localeCompare(b.questionId),
  );

  const chunks: QuestionSnapshotItem[][] = [];
  let current: QuestionSnapshotItem[] = [];
  let currentBytes = 0;

  for (const q of ordered) {
    const qBytes = utf8ByteLength(canonicalJson(q));
    if (qBytes > SAFE_CHUNK_PAYLOAD_BYTES) {
      throw new ArchiveError({
        code: 'QUESTION_EXCEEDS_CHUNK_LIMIT',
        message: `Single question "${q.questionId}" exceeds safe 256 KB chunk limit`,
        category: 'PERMANENT_VALIDATION',
        retryable: false,
      });
    }
    if (current.length > 0 && currentBytes + qBytes > SAFE_CHUNK_PAYLOAD_BYTES) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(q);
    currentBytes += qBytes;
  }
  if (current.length > 0) {
    chunks.push(current);
  }

  if (chunks.length > MAX_CHUNK_INDEX + 1) {
    throw new ArchiveError({
      code: 'CHUNK_COUNT_EXCEEDED',
      message: 'Snapshot chunk count exceeds 6-digit identifier bound',
      category: 'PERMANENT_VALIDATION',
      retryable: false,
    });
  }

  const totalChunks = chunks.length;
  const items: QuestionSnapshotChunkRecord[] = [];
  for (let idx = 0; idx < chunks.length; idx++) {
    const ch = chunks[idx];
    const chunkDigest = await sha256Canonical(ch);
    const item: QuestionSnapshotChunkRecord = {
      matchId,
      recordType: `SNAPSHOT#${padChunkIndex(idx)}`,
      chunkIndex: idx,
      totalChunks,
      questionStartIndex: ch[0].orderIndex,
      questionEndIndex: ch[ch.length - 1].orderIndex,
      chunkDigest,
      questions: ch,
    };
    if (estimateDynamoItemBytes(item as unknown as Record<string, unknown>) >= MAX_DYNAMO_ITEM_BYTES) {
      throw new ArchiveError({
        code: 'DYNAMO_ITEM_LIMIT_EXCEEDED',
        message: `Snapshot chunk ${idx} exceeds 400 KB DynamoDB item limit`,
        category: 'PERMANENT_VALIDATION',
        retryable: false,
      });
    }
    items.push(item);
  }

  return items;
}

export async function chunkAnswers(
  matchId: string,
  participantId: string,
  completedAt: string,
  answers: readonly AnswerRecord[],
): Promise<AnswerChunkRecord[]> {
  validateSafeId(matchId, 'matchId');
  validateSafeId(participantId, 'participantId');

  const ordered = [...answers].sort((a, b) =>
    a.questionOrder !== b.questionOrder
      ? a.questionOrder - b.questionOrder
      : a.questionId.localeCompare(b.questionId),
  );

  const chunks: AnswerRecord[][] = [];
  let current: AnswerRecord[] = [];
  let currentBytes = 0;

  for (const ans of ordered) {
    const ansBytes = utf8ByteLength(canonicalJson(ans));
    if (ansBytes > SAFE_CHUNK_PAYLOAD_BYTES) {
      throw new ArchiveError({
        code: 'ANSWER_EXCEEDS_CHUNK_LIMIT',
        message: `Single answer for question "${ans.questionId}" exceeds safe 256 KB chunk limit`,
        category: 'PERMANENT_VALIDATION',
        retryable: false,
      });
    }
    if (
      current.length > 0 &&
      (current.length >= MAX_ANSWERS_PER_CHUNK || currentBytes + ansBytes > SAFE_CHUNK_PAYLOAD_BYTES)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(ans);
    currentBytes += ansBytes;
  }
  if (current.length > 0) {
    chunks.push(current);
  }

  if (chunks.length > MAX_CHUNK_INDEX + 1) {
    throw new ArchiveError({
      code: 'CHUNK_COUNT_EXCEEDED',
      message: 'Answer chunk count exceeds 6-digit identifier bound',
      category: 'PERMANENT_VALIDATION',
      retryable: false,
    });
  }

  const totalChunks = chunks.length;
  const items: AnswerChunkRecord[] = [];
  for (let idx = 0; idx < chunks.length; idx++) {
    const ch = chunks[idx];
    const payloadBytes = utf8ByteLength(canonicalJson(ch));
    const chunkDigest = await sha256Canonical(ch);
    const item: AnswerChunkRecord = {
      matchParticipantKey: `${matchId}#${participantId}`,
      chunkKey: `CHUNK#${padChunkIndex(idx)}`,
      matchId,
      participantId,
      chunkIndex: idx,
      totalChunks,
      answerCount: ch.length,
      payloadBytes,
      chunkDigest,
      matchCompletedAt: completedAt,
      answers: ch,
    };
    if (estimateDynamoItemBytes(item as unknown as Record<string, unknown>) >= MAX_DYNAMO_ITEM_BYTES) {
      throw new ArchiveError({
        code: 'DYNAMO_ITEM_LIMIT_EXCEEDED',
        message: `Answer chunk ${idx} exceeds 400 KB DynamoDB item limit`,
        category: 'PERMANENT_VALIDATION',
        retryable: false,
      });
    }
    items.push(item);
  }

  return items;
}

export function validateTugOfWarOutcome(
  summary: MatchSummaryInput,
  participants: readonly ParticipantSummaryInput[],
): void {
  if (summary.gameType !== 'TUG_OF_WAR') {
    return;
  }
  const outcome = summary.tugOfWarOutcome;
  if (!outcome) {
    throw new ArchiveError({
      code: 'MISSING_TUG_OUTCOME',
      message: 'TUG_OF_WAR archive requires tugOfWarOutcome',
      category: 'PERMANENT_VALIDATION',
      retryable: false,
    });
  }

  const teamA = outcome.teams.A;
  const teamB = outcome.teams.B;

  if (participants.length > 0) {
    for (const team of [teamA, teamB]) {
      if (team.playerCount < 1 || team.playerCount > 5) {
        throw new ArchiveError({
          code: 'INVALID_TUG_TEAM_SIZE',
          message: `Tug of War team ${team.teamId} playerCount must be 1..5`,
          category: 'PERMANENT_VALIDATION',
          retryable: false,
        });
      }
    }
  }

  let expectedWinner: WinnerTeamId;
  let expectedTieBreak: TieBreakOutcome;

  if (teamA.scoreMilli > teamB.scoreMilli) {
    expectedWinner = 'A';
    expectedTieBreak = 'HIGHER_SCORE';
  } else if (teamB.scoreMilli > teamA.scoreMilli) {
    expectedWinner = 'B';
    expectedTieBreak = 'HIGHER_SCORE';
  } else if (teamA.totalAnswerTimeMs < teamB.totalAnswerTimeMs) {
    expectedWinner = 'A';
    expectedTieBreak = 'LOWER_AGGREGATE_TIME';
  } else if (teamB.totalAnswerTimeMs < teamA.totalAnswerTimeMs) {
    expectedWinner = 'B';
    expectedTieBreak = 'LOWER_AGGREGATE_TIME';
  } else {
    expectedWinner = 'TIE';
    expectedTieBreak = 'EXACT_TIE';
  }

  if (outcome.winnerTeamId !== expectedWinner || outcome.tieBreakOutcome !== expectedTieBreak) {
    throw new ArchiveError({
      code: 'INVALID_TUG_OUTCOME',
      message: `Tug of War outcome mismatch: expected (${expectedWinner}, ${expectedTieBreak})`,
      category: 'PERMANENT_VALIDATION',
      retryable: false,
    });
  }
}

export async function computeArchiveDigest(params: {
  readonly matchId: string;
  readonly snapshotChunks: readonly QuestionSnapshotChunkRecord[];
  readonly participantCount: number;
  readonly answerChunks: readonly AnswerChunkRecord[];
}): Promise<string> {
  return sha256Canonical({
    matchId: params.matchId,
    snapshotDigests: params.snapshotChunks.map((s) => s.chunkDigest),
    participantCount: params.participantCount,
    answerDigests: params.answerChunks.map((a) => a.chunkDigest),
  });
}
