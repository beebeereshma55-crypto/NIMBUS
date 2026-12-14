import type { WorkerEnv } from './env';

export interface StudentRegistryEntry {
  readonly studentId: string;
  readonly fullName: string;
  readonly rollNumber?: string;
  readonly branch?: string;
  readonly section?: string;
}

export interface StudentRegistryRow extends StudentRegistryEntry {
  readonly isActive: boolean;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface StudentImportResult {
  readonly totalRows: number;
  readonly insertedRows: number;
  readonly updatedRows: number;
  readonly skippedRows: number;
}

interface StudentDbRow extends Record<string, unknown> {
  student_id: string;
  full_name: string;
  roll_number: string | null;
  branch: string | null;
  section: string | null;
  is_active: number;
  created_at_ms: number;
  updated_at_ms: number;
}

function database(env: WorkerEnv): D1Database {
  if (!env.STUDENT_REGISTRY) {
    throw new Error('STUDENT_REGISTRY_NOT_CONFIGURED');
  }
  return env.STUDENT_REGISTRY;
}

function normalizeEntry(value: StudentRegistryEntry): StudentRegistryEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('INVALID_STUDENT_ENTRY');
  }
  if (typeof value.studentId !== 'string' || typeof value.fullName !== 'string') {
    throw new Error('INVALID_STUDENT_ENTRY');
  }
  for (const field of ['rollNumber', 'branch', 'section'] as const) {
    if (value[field] !== undefined && typeof value[field] !== 'string') {
      throw new Error(`INVALID_STUDENT_FIELD:${field}`);
    }
  }
  const studentId = value.studentId.trim().toUpperCase();
  const fullName = value.fullName.trim().replace(/\\s+/g, ' ');
  if (!/^(?:\\d{7}|[ONSR]\\d{6})$/.test(studentId)) {
    throw new Error(`INVALID_STUDENT_ID:${studentId}`);
  }
  if (!fullName || fullName.length > 120) {
    throw new Error(`INVALID_STUDENT_NAME:${studentId}`);
  }
  return {
    studentId,
    fullName,
    ...(value.rollNumber?.trim() ? { rollNumber: value.rollNumber.trim() } : {}),
    ...(value.branch?.trim() ? { branch: value.branch.trim().toUpperCase() } : {}),
    ...(value.section?.trim() ? { section: value.section.trim().toUpperCase() } : {}),
  };
}

function mapRow(row: StudentDbRow): StudentRegistryRow {
  return {
    studentId: row.student_id,
    fullName: row.full_name,
    ...(row.roll_number ? { rollNumber: row.roll_number } : {}),
    ...(row.branch ? { branch: row.branch } : {}),
    ...(row.section ? { section: row.section } : {}),
    isActive: row.is_active === 1,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

export async function searchStudents(
  env: WorkerEnv,
  query: string,
  limit = 100,
): Promise<readonly StudentRegistryRow[]> {
  const db = database(env);
  const q = query.trim().slice(0, 120);
  const rows = q
    ? await db.prepare(`SELECT * FROM students
        WHERE student_id = ?1 OR full_name LIKE ?2 ESCAPE '\\\\' OR roll_number LIKE ?2 ESCAPE '\\\\'
        ORDER BY full_name COLLATE NOCASE LIMIT ?3`)
        .bind(q.toUpperCase(), `%${q.replace(/[\\%_]/g, '\\\\.bind(q.toUpperCase(), `%${q.replace(/[\\%_]/g, '')}%`, Math.min(Math.max(limit, 1), 200))')}%`, Math.min(Math.max(limit, 1), 200))
        .all<StudentDbRow>()
    : await db.prepare('SELECT * FROM students ORDER BY full_name COLLATE NOCASE LIMIT ?1')
        .bind(Math.min(Math.max(limit, 1), 200))
        .all<StudentDbRow>();
  return (rows.results ?? []).map(mapRow);
}

export async function importStudents(
  env: WorkerEnv,
  importedBy: string,
  entries: readonly StudentRegistryEntry[],
): Promise<StudentImportResult> {
  if (entries.length < 1 || entries.length > 1000) {
    throw new Error('STUDENT_IMPORT_SIZE_INVALID');
  }
  const normalized = entries.map(normalizeEntry);
  const byId = new Map<string, StudentRegistryEntry>();
  for (const entry of normalized) {
    if (byId.has(entry.studentId)) throw new Error(`DUPLICATE_STUDENT_ID:${entry.studentId}`);
    byId.set(entry.studentId, entry);
  }

  const db = database(env);
  const ids = normalized.map((entry) => entry.studentId);
  let existing = 0;
  for (let offset = 0; offset < ids.length; offset += 80) {
    const chunk = ids.slice(offset, offset + 80);
    const placeholders = chunk.map((_, index) => `?${index + 1}`).join(',');
    const result = await db.prepare(`SELECT COUNT(*) AS count FROM students WHERE student_id IN (${placeholders})`)
      .bind(...chunk).first<{ count: number }>();
    existing += Number(result?.count ?? 0);
  }

  const now = Date.now();
  const statements = normalized.map((entry) =>
    db.prepare(`INSERT INTO students
      (student_id, full_name, roll_number, branch, section, is_active, created_at_ms, updated_at_ms)
      VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?6)
      ON CONFLICT(student_id) DO UPDATE SET
        full_name = excluded.full_name,
        roll_number = excluded.roll_number,
        branch = excluded.branch,
        section = excluded.section,
        is_active = 1,
        updated_at_ms = excluded.updated_at_ms`)
      .bind(entry.studentId, entry.fullName, entry.rollNumber ?? null,
        entry.branch ?? null, entry.section ?? null, now),
  );
  for (let offset = 0; offset < statements.length; offset += 100) {
    await db.batch(statements.slice(offset, offset + 100));
  }

  const batchId = crypto.randomUUID();
  await db.prepare(`INSERT INTO student_import_batches
    (batch_id, imported_by, total_rows, inserted_rows, updated_rows, skipped_rows, created_at_ms)
    VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)`)
    .bind(batchId, importedBy, normalized.length, normalized.length - existing, existing, now).run();

  return {
    totalRows: normalized.length,
    insertedRows: normalized.length - existing,
    updatedRows: existing,
    skippedRows: 0,
  };
}
