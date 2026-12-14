import {
  AuthorizedRosterEntrySchema,
  type AuthorizedRosterEntry,
} from '../contracts/api';
import { parseCsvRows, parseXlsxRows } from './spreadsheet';

export interface StagedRosterDiagnostic {
  readonly rowNumber: number;
  readonly status: 'valid' | 'duplicate' | 'invalid';
  readonly entry?: AuthorizedRosterEntry;
  readonly errors: readonly string[];
}

export interface StagedRosterImportResult {
  readonly format: 'xlsx' | 'csv' | 'json';
  readonly totalDataRows: number;
  readonly skippedBlankRows: number;
  readonly validEntries: readonly AuthorizedRosterEntry[];
  readonly duplicateRows: readonly StagedRosterDiagnostic[];
  readonly invalidRows: readonly StagedRosterDiagnostic[];
  readonly branchCounts: Readonly<Record<string, number>>;
}

function normalizeHeaderKey(header: string): string {
  return header.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

/**
 * Maps spreadsheet headers from authorized campus rosters (`CSE-STUDENTS.xlsx`, `AIML-STUDENTS.xlsx`,
 * CSV, or JSON) strictly distinguishing `IDNO` / `ID Number` (`studentId`) from `RNO` / `Roll Number` (`rollNumber`).
 */
function buildRosterCandidate(
  headers: readonly string[],
  cells: readonly string[],
): { readonly empty: boolean; readonly candidate?: Record<string, string | undefined>; readonly preError?: string } {
  const byHeader = new Map<string, string>();
  headers.forEach((h, idx) => {
    byHeader.set(normalizeHeaderKey(h), (cells[idx] ?? '').trim());
  });

  if ([...byHeader.values()].every((v) => v === '')) {
    return { empty: true };
  }

  const get = (...keys: string[]): string => {
    for (const k of keys) {
      const val = byHeader.get(k);
      if (val !== undefined && val !== '') return val;
    }
    return '';
  };

  // Explicit student ID columns ONLY — never fall back to RNO / Roll Number
  const rawStudentId = get('idno', 'idnumber', 'studentid', 'id').toUpperCase();
  const rawName = get('studentname', 'fullname', 'name', 'displayname');
  const rawRoll = get('rno', 'rollnumber', 'rollno', 'roll');
  const rawBranch = get('branch', 'department', 'dept');
  const rawSection = get('section', 'sec');

  if (!rawStudentId && !rawName) {
    return { empty: true };
  }

  if (/^\d{1,3}$/.test(rawStudentId)) {
    return {
      empty: false,
      preError: `Student ID "${rawStudentId}" appears to be a class Roll Number; map IDNO / ID Number to studentId instead.`,
    };
  }

  return {
    empty: false,
    candidate: {
      studentId: rawStudentId,
      fullName: rawName,
      ...(rawRoll ? { rollNumber: rawRoll } : {}),
      ...(rawBranch ? { branch: rawBranch } : {}),
      ...(rawSection ? { section: rawSection } : {}),
    },
  };
}

function stageRosterCandidates(
  format: 'xlsx' | 'csv' | 'json',
  rowsWithMeta: ReadonlyArray<{
    readonly rowNumber: number;
    readonly empty?: boolean;
    readonly candidate?: unknown;
    readonly preError?: string;
  }>,
  defaultBranch?: string,
): StagedRosterImportResult {
  const seenIds = new Set<string>();
  const validEntries: AuthorizedRosterEntry[] = [];
  const duplicateRows: StagedRosterDiagnostic[] = [];
  const invalidRows: StagedRosterDiagnostic[] = [];
  const branchCounts: Record<string, number> = {};
  let skippedBlankRows = 0;

  for (const item of rowsWithMeta) {
    if (item.empty) {
      skippedBlankRows += 1;
      continue;
    }
    if (item.preError) {
      invalidRows.push({
        rowNumber: item.rowNumber,
        status: 'invalid',
        errors: [item.preError],
      });
      continue;
    }
    const candidateObj =
      item.candidate && typeof item.candidate === 'object' && !Array.isArray(item.candidate)
        ? {
            ...(item.candidate as Record<string, unknown>),
            ...(!('branch' in (item.candidate as Record<string, unknown>)) && defaultBranch
              ? { branch: defaultBranch }
              : {}),
          }
        : item.candidate;

    const parsed = AuthorizedRosterEntrySchema.safeParse(candidateObj);
    if (!parsed.success) {
      invalidRows.push({
        rowNumber: item.rowNumber,
        status: 'invalid',
        errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'row'}: ${i.message}`),
      });
      continue;
    }

    const entry: AuthorizedRosterEntry = {
      ...parsed.data,
      studentId: parsed.data.studentId.trim().toUpperCase(),
      fullName: parsed.data.fullName.trim(),
    };
    if (seenIds.has(entry.studentId)) {
      duplicateRows.push({
        rowNumber: item.rowNumber,
        status: 'duplicate',
        entry,
        errors: ['Duplicate authorized Student ID in roster'],
      });
      continue;
    }
    seenIds.add(entry.studentId);
    validEntries.push(entry);
    const branchKey = entry.branch?.trim() || 'Unspecified';
    branchCounts[branchKey] = (branchCounts[branchKey] ?? 0) + 1;
  }

  return {
    format,
    totalDataRows: validEntries.length + duplicateRows.length + invalidRows.length,
    skippedBlankRows,
    validEntries,
    duplicateRows,
    invalidRows,
    branchCounts,
  };
}

/**
 * Validates and stages an authorized student roster file (`.xlsx`, `.csv`, or `.json`).
 * Preserves clear separation between campus `studentId` (`IDNO` / `ID Number`) and `rollNumber` (`RNO` / `Roll Number`).
 */
export async function stageStudentRosterImport(params: {
  readonly fileName: string;
  readonly textContent?: string;
  readonly arrayBuffer?: ArrayBuffer;
}): Promise<StagedRosterImportResult> {
  const lower = params.fileName.toLowerCase();
  const inferredBranch = lower.includes('aiml')
    ? 'AIML'
    : lower.includes('cse')
      ? 'CS'
      : undefined;

  if (lower.endsWith('.xlsx')) {
    if (!params.arrayBuffer) {
      throw new Error('XLSX roster import requires binary workbook contents.');
    }
    const matrix = await parseXlsxRows(params.arrayBuffer);
    if (matrix.length < 2) {
      throw new Error('Roster workbook must contain a header row and at least 1 student row.');
    }
    const [headers, ...dataRows] = matrix;
    return stageRosterCandidates(
      'xlsx',
      dataRows.slice(0, 1_000).map((r, idx) => {
        const mapped = buildRosterCandidate(headers, r);
        return { rowNumber: idx + 2, ...mapped };
      }),
      inferredBranch,
    );
  }

  if (lower.endsWith('.csv')) {
    const text =
      params.textContent ?? (params.arrayBuffer ? new TextDecoder().decode(params.arrayBuffer) : '');
    const matrix = parseCsvRows(text);
    if (matrix.length < 2) {
      throw new Error('Roster CSV must contain a header row and at least 1 student row.');
    }
    const [headers, ...dataRows] = matrix;
    return stageRosterCandidates(
      'csv',
      dataRows.slice(0, 1_000).map((r, idx) => {
        const mapped = buildRosterCandidate(headers, r);
        return { rowNumber: idx + 2, ...mapped };
      }),
      inferredBranch,
    );
  }

  const text =
    params.textContent ?? (params.arrayBuffer ? new TextDecoder().decode(params.arrayBuffer) : '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Roster file is not valid JSON.');
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { roster?: unknown }).roster)
      ? (parsed as { roster: unknown[] }).roster
      : null;
  if (!list || list.length === 0) {
    throw new Error('JSON roster must be a non-empty array or { roster: [...] }.');
  }
  return stageRosterCandidates(
    'json',
    list.slice(0, 1_000).map((entry, idx) => ({
      rowNumber: idx + 1,
      candidate: entry,
    })),
    inferredBranch,
  );
}
