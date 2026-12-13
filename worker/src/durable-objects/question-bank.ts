import { DurableObject } from 'cloudflare:workers';
import {
  QUESTION_BANK_MIGRATIONS,
  runSqliteMigrations,
  type SqlStorageLike,
} from '../engine/sqlite-migrations';
import type { MatchQuestionInput } from '../engine/types';
import type { WorkerEnv } from '../env';
import { SafeIdSchema, UpsertQuestionPackSchema } from '../protocol/http-schemas';

export class QuestionBankError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(`[${code}:${statusCode}] ${message}`);
    this.name = 'QuestionBankError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

interface QuestionPackRow extends Record<string, unknown> {
  pack_id: string;
  title: string;
  topic: string;
  questions_json: string;
  question_count: number;
  created_by_admin_id: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface StoredQuestionPackView {
  readonly packId: string;
  readonly title: string;
  readonly topic: string;
  readonly updatedAtIso: string;
  readonly createdByAdminId: string;
  readonly questions: readonly MatchQuestionInput[];
}

function mapPackRow(row: QuestionPackRow): StoredQuestionPackView {
  return {
    packId: row.pack_id,
    title: row.title,
    topic: row.topic,
    updatedAtIso: new Date(row.updated_at_ms).toISOString(),
    createdByAdminId: row.created_by_admin_id,
    questions: JSON.parse(row.questions_json) as MatchQuestionInput[],
  };
}

/**
 * Authoritative SQLite-backed Durable Object storing reusable NIMBUS question packs.
 */
export class QuestionBank extends DurableObject<WorkerEnv> {
  private readonly sql: SqlStorageLike;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.sql = ctx.storage.sql as unknown as SqlStorageLike;

    ctx.blockConcurrencyWhile(async () => {
      runSqliteMigrations({
        sql: this.sql,
        transactionSync: (fn) => this.ctx.storage.transactionSync(fn),
        migrations: QUESTION_BANK_MIGRATIONS,
      });
    });
  }

  public async listPacks(): Promise<StoredQuestionPackView[]> {
    const rows = this.sql
      .exec<QuestionPackRow>(
        'SELECT pack_id, title, topic, questions_json, question_count, created_by_admin_id, created_at_ms, updated_at_ms FROM question_packs ORDER BY updated_at_ms DESC LIMIT 200',
      )
      .toArray();
    return rows.map(mapPackRow);
  }

  public async getPack(packId: string): Promise<StoredQuestionPackView | null> {
    if (!SafeIdSchema.safeParse(packId).success) {
      throw new QuestionBankError('INVALID_IDENTIFIER', 'Invalid packId format', 400);
    }
    const rows = this.sql
      .exec<QuestionPackRow>(
        'SELECT pack_id, title, topic, questions_json, question_count, created_by_admin_id, created_at_ms, updated_at_ms FROM question_packs WHERE pack_id = ?',
        packId,
      )
      .toArray();
    return rows.length > 0 ? mapPackRow(rows[0]) : null;
  }

  public async upsertPack(params: {
    readonly adminId: string;
    readonly payload: unknown;
  }): Promise<StoredQuestionPackView> {
    const parsed = UpsertQuestionPackSchema.safeParse(params.payload);
    if (!parsed.success) {
      throw new QuestionBankError(
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => `${i.path.join('.') || 'pack'}: ${i.message}`).join('; '),
        400,
      );
    }

    const seenQIds = new Set<string>();
    const normalizedQuestions: MatchQuestionInput[] = parsed.data.questions.map((q, idx) => {
      if (seenQIds.has(q.questionId)) {
        throw new QuestionBankError(
          'DUPLICATE_QUESTION_ID',
          `Duplicate questionId "${q.questionId}" in pack`,
          400,
        );
      }
      seenQIds.add(q.questionId);
      const acceptedAnswers =
        q.questionType === 'EXACT_MATCH'
          ? (q.acceptedAnswers && q.acceptedAnswers.length > 0
              ? q.acceptedAnswers
              : [q.correctOptionId]
            ).map((a) => a.trim())
          : undefined;

      return {
        questionId: q.questionId,
        orderIndex: idx,
        questionType: q.questionType,
        ...(q.topic?.trim() ? { topic: q.topic.trim() } : {}),
        prompt: q.prompt.trim(),
        options:
          q.questionType === 'EXACT_MATCH'
            ? []
            : q.options.map((o) => ({ optionId: o.optionId.trim(), label: o.label.trim() })),
        correctOptionId:
          q.questionType === 'EXACT_MATCH'
            ? acceptedAnswers![0] ?? q.correctOptionId.trim()
            : q.correctOptionId.trim(),
        ...(acceptedAnswers ? { acceptedAnswers } : {}),
        explanation: q.explanation.trim(),
        timeLimitSec: q.timeLimitSec,
        basePoints: q.basePoints,
      };
    });

    const nowMs = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        `INSERT INTO question_packs (
          pack_id, title, topic, questions_json, question_count,
          created_by_admin_id, created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(pack_id) DO UPDATE SET
          title = excluded.title,
          topic = excluded.topic,
          questions_json = excluded.questions_json,
          question_count = excluded.question_count,
          updated_at_ms = excluded.updated_at_ms`,
        parsed.data.packId,
        parsed.data.title.trim(),
        parsed.data.topic.trim() || 'General',
        JSON.stringify(normalizedQuestions),
        normalizedQuestions.length,
        params.adminId,
        nowMs,
        nowMs,
      );
    });

    const saved = await this.getPack(parsed.data.packId);
    return saved!;
  }

  public async deletePack(packId: string): Promise<{ readonly deleted: boolean; readonly packId: string }> {
    if (!SafeIdSchema.safeParse(packId).success) {
      throw new QuestionBankError('INVALID_IDENTIFIER', 'Invalid packId format', 400);
    }
    let existed = false;
    this.ctx.storage.transactionSync(() => {
      const existing = this.sql
        .exec<{ pack_id: string }>('SELECT pack_id FROM question_packs WHERE pack_id = ?', packId)
        .toArray();
      existed = existing.length > 0;
      if (existed) {
        this.sql.exec('DELETE FROM question_packs WHERE pack_id = ?', packId);
      }
    });
    return { deleted: existed, packId };
  }
}
