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

export interface StudentSearchFilter {
  readonly query?: string;
  readonly branch?: string;
  readonly section?: string;
  readonly status?: 'all' | 'active' | 'inactive';
  readonly limit?: number;
}

export interface StudentSearchResult {
  readonly students: readonly StudentRegistryRow[];
  readonly total: number;
  readonly activeTotal: number;
  readonly branches: readonly string[];
  readonly sections: readonly string[];
}

export const STUDENT_ID_REGEX = /^(?:\d{7}|[ONSR]\d{6})$/;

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

export function normalizeStudentId(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidStudentId(raw: string): boolean {
  return STUDENT_ID_REGEX.test(normalizeStudentId(raw));
}

export function normalizeStudentEntry(value: StudentRegistryEntry): StudentRegistryEntry {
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
  const studentId = normalizeStudentId(value.studentId);
  const fullName = value.fullName.trim().replace(/\s+/g, ' ');
  if (!STUDENT_ID_REGEX.test(studentId)) {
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

export async function getStudentById(
  env: WorkerEnv,
  rawStudentId: string,
): Promise<StudentRegistryRow | null> {
  if (!env.STUDENT_REGISTRY) {
    return null;
  }
  const studentId = normalizeStudentId(rawStudentId);
  if (!STUDENT_ID_REGEX.test(studentId)) {
    return null;
  }
  const row = await env.STUDENT_REGISTRY
    .prepare('SELECT * FROM students WHERE student_id = ?1 LIMIT 1')
    .bind(studentId)
    .first<StudentDbRow>();
  return row ? mapRow(row) : null;
}

export async function searchStudentsWithMeta(
  env: WorkerEnv,
  filter: StudentSearchFilter = {},
): Promise<StudentSearchResult> {
  const db = database(env);
  const q = (filter.query ?? '').trim().slice(0, 120);
  const branch = (filter.branch ?? '').trim().toUpperCase();
  const section = (filter.section ?? '').trim().toUpperCase();
  const status = filter.status ?? 'all';
  const limit = Math.min(Math.max(filter.limit ?? 150, 1), 300);

  const clauses: string[] = [];
  const bindings: unknown[] = [];

  if (q) {
    const cleanLike = `%${q.replace(/[\\%_]/g, '')}%`;
    clauses.push(
      `(student_id = ?${bindings.length + 1} OR student_id LIKE ?${bindings.length + 2} OR full_name LIKE ?${bindings.length + 2} OR roll_number LIKE ?${bindings.length + 2})`,
    );
    bindings.push(q.toUpperCase(), cleanLike);
  }
  if (branch) {
    clauses.push(`UPPER(COALESCE(branch, '')) = ?${bindings.length + 1}`);
    bindings.push(branch);
  }
  if (section) {
    clauses.push(`UPPER(COALESCE(section, '')) = ?${bindings.length + 1}`);
    bindings.push(section);
  }
  if (status === 'active') {
    clauses.push('is_active = 1');
  } else if (status === 'inactive') {
    clauses.push('is_active = 0');
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const limitPlaceholder = `?${bindings.length + 1}`;

  const [rowsRes, countRes, activeRes, branchRes, sectionRes] = await Promise.all([
    db
      .prepare(`SELECT * FROM students ${whereSql} ORDER BY full_name COLLATE NOCASE LIMIT ${limitPlaceholder}`)
      .bind(...bindings, limit)
      .all<StudentDbRow>(),
    db.prepare('SELECT COUNT(*) AS count FROM students').first<{ count: number }>(),
    db.prepare('SELECT COUNT(*) AS count FROM students WHERE is_active = 1').first<{ count: number }>(),
    db
      .prepare("SELECT DISTINCT branch FROM students WHERE branch IS NOT NULL AND TRIM(branch) != '' ORDER BY branch ASC")
      .all<{ branch: string }>(),
    db
      .prepare("SELECT DISTINCT section FROM students WHERE section IS NOT NULL AND TRIM(section) != '' ORDER BY section ASC")
      .all<{ section: string }>(),
  ]);

  return {
    students: (rowsRes.results ?? []).map(mapRow),
    total: Number(countRes?.count ?? 0),
    activeTotal: Number(activeRes?.count ?? 0),
    branches: (branchRes.results ?? []).map((r) => r.branch),
    sections: (sectionRes.results ?? []).map((r) => r.section),
  };
}

export async function searchStudents(
  env: WorkerEnv,
  query: string,
  limit = 100,
): Promise<readonly StudentRegistryRow[]> {
  const res = await searchStudentsWithMeta(env, { query, limit });
  return res.students;
}

export async function updateStudentDetails(
  env: WorkerEnv,
  rawStudentId: string,
  details: Omit<StudentRegistryEntry, 'studentId'>,
): Promise<StudentRegistryRow | null> {
  const studentId = normalizeStudentId(rawStudentId);
  if (!STUDENT_ID_REGEX.test(studentId)) throw new Error(`INVALID_STUDENT_ID:${studentId}`);
  const normalized = normalizeStudentEntry({ studentId, ...details });
  const db = database(env);
  const now = Date.now();
  await db.prepare(
    `UPDATE students SET full_name = ?1, roll_number = ?2, branch = ?3, section = ?4, updated_at_ms = ?5
     WHERE student_id = ?6`,
  ).bind(normalized.fullName, normalized.rollNumber ?? null, normalized.branch ?? null,
    normalized.section ?? null, now, studentId).run();
  return getStudentById(env, studentId);
}

export async function setStudentActiveStatus(
  env: WorkerEnv,
  rawStudentId: string,
  isActive: boolean,
): Promise<StudentRegistryRow | null> {
  const db = database(env);
  const studentId = normalizeStudentId(rawStudentId);
  if (!STUDENT_ID_REGEX.test(studentId)) {
    throw new Error(`INVALID_STUDENT_ID:${studentId}`);
  }
  const now = Date.now();
  await db
    .prepare('UPDATE students SET is_active = ?1, updated_at_ms = ?2 WHERE student_id = ?3')
    .bind(isActive ? 1 : 0, now, studentId)
    .run();
  return getStudentById(env, studentId);
}

export async function importStudents(
  env: WorkerEnv,
  importedBy: string,
  entries: readonly StudentRegistryEntry[],
): Promise<StudentImportResult> {
  if (entries.length < 1 || entries.length > 1000) {
    throw new Error('STUDENT_IMPORT_SIZE_INVALID');
  }
  const normalized = entries.map(normalizeStudentEntry);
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
    const result = await db
      .prepare(`SELECT COUNT(*) AS count FROM students WHERE student_id IN (${placeholders})`)
      .bind(...chunk)
      .first<{ count: number }>();
    existing += Number(result?.count ?? 0);
  }

  const now = Date.now();
  const statements = normalized.map((entry) =>
    db
      .prepare(
        `INSERT INTO students
          (student_id, full_name, roll_number, branch, section, is_active, created_at_ms, updated_at_ms)
          VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?6)
          ON CONFLICT(student_id) DO UPDATE SET
            full_name = excluded.full_name,
            roll_number = excluded.roll_number,
            branch = excluded.branch,
            section = excluded.section,
            is_active = 1,
            updated_at_ms = excluded.updated_at_ms`,
      )
      .bind(
        entry.studentId,
        entry.fullName,
        entry.rollNumber ?? null,
        entry.branch ?? null,
        entry.section ?? null,
        now,
      ),
  );
  for (let offset = 0; offset < statements.length; offset += 100) {
    await db.batch(statements.slice(offset, offset + 100));
  }

  const insertedRows = Math.max(0, normalized.length - existing);
  const updatedRows = Math.min(normalized.length, existing);
  const batchId = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO student_import_batches
        (batch_id, imported_by, total_rows, inserted_rows, updated_rows, skipped_rows, created_at_ms)
        VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)`,
    )
    .bind(batchId, importedBy, normalized.length, insertedRows, updatedRows, now)
    .run();

  return {
    totalRows: normalized.length,
    insertedRows,
    updatedRows,
    skippedRows: 0,
  };
}
