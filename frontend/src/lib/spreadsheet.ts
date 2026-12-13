import { MatchQuestionSchema, type MatchQuestionInput } from '../contracts/api';

export type ImportFormat = 'json' | 'csv' | 'xlsx';

export interface StagedRowDiagnostic {
  readonly rowNumber: number;
  readonly status: 'valid' | 'duplicate' | 'invalid';
  readonly question?: MatchQuestionInput;
  readonly duplicateReason?: string;
  readonly errors: readonly string[];
  readonly rawPreview: string;
}

export interface StagedImportResult {
  readonly format: ImportFormat;
  readonly detectedTitle?: string;
  readonly detectedTopic?: string;
  readonly totalRows: number;
  readonly validQuestions: readonly MatchQuestionInput[];
  readonly duplicateRows: readonly StagedRowDiagnostic[];
  readonly invalidRows: readonly StagedRowDiagnostic[];
  readonly rows: readonly StagedRowDiagnostic[];
}

const OPTION_KEYS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;

const CSV_HEADERS = [
  'questionId',
  'prompt',
  'optionA',
  'optionB',
  'optionC',
  'optionD',
  'correctOptionId',
  'timeLimitSec',
  'basePoints',
  'explanation',
  'questionType',
  'topic',
  'acceptedAnswers',
] as const;

function sanitizeId(raw: string, fallbackIndex: number): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 64);
  if (/^[a-zA-Z0-9_-]{4,64}$/.test(cleaned)) return cleaned;
  return `q_${String(fallbackIndex + 1).padStart(3, '0')}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizePrompt(prompt: string): string {
  return prompt.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * RFC-4180 compliant CSV parser supporting quoted commas, doubled quotes, and CRLF/LF newlines.
 */
export function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function serializeQuestionsToCsv(questions: readonly MatchQuestionInput[]): string {
  const lines = [CSV_HEADERS.join(',')];
  for (const q of questions) {
    const qType = q.questionType ?? 'MULTIPLE_CHOICE';
    const optById = new Map(q.options.map((o) => [o.optionId.toLowerCase(), o.label]));
    const accepted =
      qType === 'EXACT_MATCH'
        ? (q.acceptedAnswers && q.acceptedAnswers.length > 0
            ? q.acceptedAnswers
            : [q.correctOptionId]
          ).join(' | ')
        : '';
    const row = [
      q.questionId,
      q.prompt,
      qType === 'EXACT_MATCH' ? '' : optById.get('a') ?? q.options[0]?.label ?? '',
      qType === 'EXACT_MATCH' ? '' : optById.get('b') ?? q.options[1]?.label ?? '',
      qType === 'EXACT_MATCH' ? '' : optById.get('c') ?? q.options[2]?.label ?? '',
      qType === 'EXACT_MATCH' ? '' : optById.get('d') ?? q.options[3]?.label ?? '',
      q.correctOptionId,
      q.timeLimitSec,
      q.basePoints,
      q.explanation,
      qType,
      q.topic ?? '',
      accepted,
    ];
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return lines.join('\r\n');
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

function encodeXmlEntities(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function columnLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function columnIndexToLetters(index: number): string {
  let n = index + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

export const MAX_XLSX_FILE_BYTES = 4 * 1024 * 1024; // 4 MiB compressed input limit
export const MAX_XLSX_ZIP_ENTRIES = 256;
export const MAX_XLSX_ENTRY_UNCOMPRESSED_BYTES = 12 * 1024 * 1024; // 12 MiB per XML entry
export const MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES = 16 * 1024 * 1024; // 16 MiB total extracted archive

async function inflateRawBytes(
  compressed: Uint8Array,
  maxBytes: number,
  entryName: string,
): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const payload = new Uint8Array(compressed.byteLength);
  payload.set(compressed);

  const writePromise = writer
    .write(payload)
    .then(() => writer.close())
    .catch(() => {
      // Aborted or errored stream is surfaced on the readable side below.
    });

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel('Decompressed entry exceeded safety limit').catch(() => undefined);
        await writer.abort('Decompressed entry exceeded safety limit').catch(() => undefined);
        throw new Error(
          `XLSX entry "${entryName}" exceeds the ${Math.round(MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES / (1024 * 1024))} MB decompressed size limit.`,
        );
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('decompressed size limit')) {
      throw err;
    }
    throw new Error(`Malformed or corrupted XLSX archive: failed to decompress "${entryName}".`);
  } finally {
    await writePromise;
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function unzipEntries(buffer: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  if (buffer.byteLength === 0) {
    throw new Error('Invalid XLSX archive: file is empty.');
  }
  if (buffer.byteLength > MAX_XLSX_FILE_BYTES) {
    throw new Error(
      `XLSX archive exceeds the ${Math.round(MAX_XLSX_FILE_BYTES / (1024 * 1024))} MB file size limit.`,
    );
  }
  if (buffer.byteLength < 22) {
    throw new Error('Invalid XLSX archive: file is truncated.');
  }

  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const decoder = new TextDecoder();

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const searchStart = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= searchStart; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid XLSX archive: missing ZIP directory.');
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  if (entryCount === 0) {
    throw new Error('Invalid XLSX archive: archive contains no entries.');
  }
  if (entryCount > MAX_XLSX_ZIP_ENTRIES) {
    throw new Error(
      `XLSX archive contains ${entryCount} entries, exceeding the ${MAX_XLSX_ZIP_ENTRIES}-entry safety limit.`,
    );
  }

  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset >= bytes.length || cdOffset + cdSize > bytes.length) {
    throw new Error('Corrupted XLSX archive: ZIP central directory offset is out of bounds.');
  }

  const entries = new Map<string, Uint8Array>();
  let totalDecompressedBytes = 0;

  let ptr = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (ptr + 46 > bytes.length) {
      throw new Error('Corrupted XLSX archive: truncated ZIP central directory entry.');
    }
    if (view.getUint32(ptr, true) !== 0x02014b50) {
      throw new Error('Corrupted XLSX ZIP central directory.');
    }
    const method = view.getUint16(ptr + 10, true);
    const compressedSize = view.getUint32(ptr + 20, true);
    const declaredUncompressedSize = view.getUint32(ptr + 24, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);

    if (ptr + 46 + nameLen + extraLen + commentLen > bytes.length) {
      throw new Error('Corrupted XLSX archive: ZIP entry metadata exceeds archive bounds.');
    }
    const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    if (declaredUncompressedSize > MAX_XLSX_ENTRY_UNCOMPRESSED_BYTES) {
      throw new Error(
        `XLSX entry "${name}" declares ${Math.round(declaredUncompressedSize / (1024 * 1024))} MB uncompressed, exceeding the ${Math.round(MAX_XLSX_ENTRY_UNCOMPRESSED_BYTES / (1024 * 1024))} MB entry limit.`,
      );
    }
    if (totalDecompressedBytes + declaredUncompressedSize > MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error(
        `XLSX archive exceeds the ${Math.round(MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES / (1024 * 1024))} MB total decompressed size limit.`,
      );
    }

    if (localHeaderOffset + 30 > bytes.length) {
      throw new Error(`Corrupted XLSX archive: invalid local header offset for "${name}".`);
    }
    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error(`Corrupted XLSX archive: invalid local file header for "${name}".`);
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart > bytes.length || dataStart + compressedSize > bytes.length) {
      throw new Error(`Corrupted XLSX archive: compressed data out of bounds for "${name}".`);
    }

    const rawSlice = bytes.subarray(dataStart, dataStart + compressedSize);
    const remainingBudget = MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES - totalDecompressedBytes;
    const entryBudget = Math.min(MAX_XLSX_ENTRY_UNCOMPRESSED_BYTES, remainingBudget);

    if (method === 0) {
      if (rawSlice.byteLength > entryBudget) {
        throw new Error(
          `XLSX archive exceeds the ${Math.round(MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES / (1024 * 1024))} MB total decompressed size limit.`,
        );
      }
      totalDecompressedBytes += rawSlice.byteLength;
      entries.set(name, rawSlice);
    } else if (method === 8) {
      const inflated = await inflateRawBytes(rawSlice, entryBudget, name);
      totalDecompressedBytes += inflated.byteLength;
      if (totalDecompressedBytes > MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error(
          `XLSX archive exceeds the ${Math.round(MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES / (1024 * 1024))} MB total decompressed size limit.`,
        );
      }
      entries.set(name, inflated);
    }
  }
  return entries;
}

function parseSharedStringsXml(xml: string): string[] {
  const items: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1];
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let combined = '';
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(inner)) !== null) {
      combined += decodeXmlEntities(tMatch[1]);
    }
    items.push(combined);
  }
  return items;
}

function parseWorksheetXml(xml: string, sharedStrings: readonly string[]): string[][] {
  const rows: string[][] = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const rowContent = rowMatch[1];
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    const rowValues: string[] = [];
    let nextCol = 0;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowContent)) !== null) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2];
      const refMatch = /\br="([A-Z]+)\d+"/i.exec(attrs);
      const colIdx = refMatch ? columnLettersToIndex(refMatch[1].toUpperCase()) : nextCol;
      nextCol = colIdx + 1;

      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : '';

      let value = '';
      if (cellType === 'inlineStr') {
        const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRegex.exec(inner)) !== null) {
          value += decodeXmlEntities(tMatch[1]);
        }
      } else {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        if (cellType === 's') {
          const idx = Number(rawV);
          value = Number.isInteger(idx) ? (sharedStrings[idx] ?? '') : '';
        } else {
          value = rawV;
        }
      }
      while (rowValues.length < colIdx) rowValues.push('');
      rowValues[colIdx] = value;
    }
    if (rowValues.some((v) => v.trim().length > 0)) {
      rows.push(rowValues);
    }
  }
  return rows;
}

/**
 * Parses an Excel .xlsx file ArrayBuffer (first worksheet) into string matrix rows without external dependencies.
 */
export async function parseXlsxRows(buffer: ArrayBuffer): Promise<string[][]> {
  const entries = await unzipEntries(buffer);
  const decoder = new TextDecoder();

  const sharedStringsBytes = entries.get('xl/sharedStrings.xml');
  const sharedStrings = sharedStringsBytes
    ? parseSharedStringsXml(decoder.decode(sharedStringsBytes))
    : [];

  let sheetBytes = entries.get('xl/worksheets/sheet1.xml');
  if (!sheetBytes) {
    for (const [name, content] of entries.entries()) {
      if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(name)) {
        sheetBytes = content;
        break;
      }
    }
  }
  if (!sheetBytes) {
    throw new Error('No worksheet found inside the XLSX workbook.');
  }

  return parseWorksheetXml(decoder.decode(sheetBytes), sharedStrings);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildStoreZip(files: ReadonlyArray<{ readonly name: string; readonly data: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const checksum = crc32(file.data);
    const size = file.data.byteLength;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, file.data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.byteLength + size;
  }

  const cdStart = offset;
  const cdSize = centralParts.reduce((sum, part) => sum + part.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);
  ev.setUint16(20, 0, true);

  const totalLength = offset + cdSize + eocd.byteLength;
  const output = new Uint8Array(totalLength);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    output.set(part, pos);
    pos += part.byteLength;
  }
  return output;
}

/**
 * Generates a valid Excel .xlsx binary workbook for exporting question packs.
 */
export function serializeQuestionsToXlsx(questions: readonly MatchQuestionInput[]): Uint8Array {
  const encoder = new TextEncoder();
  const rows: (string | number)[][] = [
    [...CSV_HEADERS],
    ...questions.map((q) => {
      const qType = q.questionType ?? 'MULTIPLE_CHOICE';
      const optById = new Map(q.options.map((o) => [o.optionId.toLowerCase(), o.label]));
      const accepted =
        qType === 'EXACT_MATCH'
          ? (q.acceptedAnswers && q.acceptedAnswers.length > 0
              ? q.acceptedAnswers
              : [q.correctOptionId]
            ).join(' | ')
          : '';
      return [
        q.questionId,
        q.prompt,
        qType === 'EXACT_MATCH' ? '' : optById.get('a') ?? q.options[0]?.label ?? '',
        qType === 'EXACT_MATCH' ? '' : optById.get('b') ?? q.options[1]?.label ?? '',
        qType === 'EXACT_MATCH' ? '' : optById.get('c') ?? q.options[2]?.label ?? '',
        qType === 'EXACT_MATCH' ? '' : optById.get('d') ?? q.options[3]?.label ?? '',
        q.correctOptionId,
        q.timeLimitSec,
        q.basePoints,
        q.explanation,
        qType,
        q.topic ?? '',
        accepted,
      ];
    }),
  ];

  const rowsXml = rows
    .map((cells, rIdx) => {
      const cellsXml = cells
        .map((val, cIdx) => {
          const ref = `${columnIndexToLetters(cIdx)}${rIdx + 1}`;
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `<c r="${ref}"><v>${val}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"><is><t>${encodeXmlEntities(String(val))}</t></is></c>`;
        })
        .join('');
      return `<row r="${rIdx + 1}">${cellsXml}</row>`;
    })
    .join('');

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Questions" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`;

  return buildStoreZip([
    { name: '[Content_Types].xml', data: encoder.encode(contentTypesXml) },
    { name: '_rels/.rels', data: encoder.encode(rootRelsXml) },
    { name: 'xl/workbook.xml', data: encoder.encode(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(wbRelsXml) },
    { name: 'xl/worksheets/sheet1.xml', data: encoder.encode(sheetXml) },
  ]);
}

function buildQuestionFromTabularRow(
  headers: readonly string[],
  cells: readonly string[],
  rowIndex: number,
): unknown {
  const byHeader = new Map<string, string>();
  headers.forEach((h, idx) => {
    byHeader.set(h.trim().toLowerCase().replace(/[\s_-]+/g, ''), (cells[idx] ?? '').trim());
  });

  const get = (...keys: string[]) => {
    for (const k of keys) {
      const val = byHeader.get(k);
      if (val !== undefined && val !== '') return val;
    }
    return '';
  };

  const rawType = get('questiontype', 'type').toLowerCase().replace(/[\s-]+/g, '_');
  const questionType =
    rawType === 'exact_match' || rawType === 'exact' || rawType === 'blank' || rawType === 'fill_blank'
      ? 'EXACT_MATCH'
      : 'MULTIPLE_CHOICE';

  const options: { optionId: string; label: string }[] = [];
  if (questionType === 'MULTIPLE_CHOICE') {
    for (const key of OPTION_KEYS) {
      const label = get(`option${key}`, `opt${key}`, key);
      if (label) {
        options.push({ optionId: key, label });
      }
    }
  }

  const rawTime = get('timelimitsec', 'timelimit', 'timer', 'seconds');
  const rawPoints = get('basepoints', 'points', 'score');
  const rawCorrectRaw = get('correctoptionid', 'correct', 'answer', 'correctoption');
  const rawCorrect =
    questionType === 'EXACT_MATCH' ? rawCorrectRaw.trim() : rawCorrectRaw.toLowerCase();
  const rawAccepted = get('acceptedanswers', 'answers', 'aliases');
  const acceptedAnswers =
    questionType === 'EXACT_MATCH'
      ? (rawAccepted
          ? rawAccepted
              .split(/[|;]/)
              .map((s) => s.trim())
              .filter(Boolean)
          : rawCorrect
            ? [rawCorrect]
            : [])
      : undefined;
  const rawTopic = get('topic', 'subject', 'category');
  const rawId = get('questionid', 'id');

  return {
    questionId: rawId ? sanitizeId(rawId, rowIndex) : sanitizeId('', rowIndex),
    orderIndex: rowIndex,
    questionType,
    ...(rawTopic ? { topic: rawTopic } : {}),
    prompt: get('prompt', 'question', 'text', 'title'),
    options,
    correctOptionId:
      questionType === 'EXACT_MATCH'
        ? rawCorrect || (acceptedAnswers?.[0] ?? '')
        : rawCorrect,
    ...(acceptedAnswers && acceptedAnswers.length > 0 ? { acceptedAnswers } : {}),
    explanation: get('explanation', 'notes', 'rationale'),
    timeLimitSec: rawTime ? Number(rawTime) : 60,
    basePoints: rawPoints ? Number(rawPoints) : 500,
  };
}

function stageCandidates(
  format: ImportFormat,
  candidates: readonly unknown[],
  existingQuestions: readonly MatchQuestionInput[],
  meta?: { readonly title?: string; readonly topic?: string },
): StagedImportResult {
  const existingIds = new Set(existingQuestions.map((q) => q.questionId));
  const existingPrompts = new Set(existingQuestions.map((q) => normalizePrompt(q.prompt)));
  const seenIds = new Set<string>();
  const seenPrompts = new Set<string>();

  const rows: StagedRowDiagnostic[] = [];
  const validQuestions: MatchQuestionInput[] = [];
  const duplicateRows: StagedRowDiagnostic[] = [];
  const invalidRows: StagedRowDiagnostic[] = [];

  candidates.forEach((candidate, index) => {
    const rowNumber = format === 'json' ? index + 1 : index + 2;
    const rawPreview =
      candidate && typeof candidate === 'object' && 'prompt' in candidate && typeof candidate.prompt === 'string'
        ? candidate.prompt.slice(0, 90)
        : `Row ${rowNumber}`;

    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      const diag: StagedRowDiagnostic = {
        rowNumber,
        status: 'invalid',
        errors: ['Entry must be a structured question object.'],
        rawPreview,
      };
      rows.push(diag);
      invalidRows.push(diag);
      return;
    }

    const withOrder = { ...(candidate as Record<string, unknown>), orderIndex: index };
    const parsed = MatchQuestionSchema.safeParse(withOrder);
    const errors: string[] = [];

    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        errors.push(`${issue.path.join('.') || 'row'}: ${issue.message}`);
      }
    } else if ((parsed.data.questionType ?? 'MULTIPLE_CHOICE') === 'MULTIPLE_CHOICE') {
      const optionIds = new Set(parsed.data.options.map((o) => o.optionId));
      if (optionIds.size !== parsed.data.options.length) {
        errors.push('options: Duplicate option IDs detected.');
      }
      if (!optionIds.has(parsed.data.correctOptionId)) {
        errors.push(
          `correctOptionId: "${parsed.data.correctOptionId}" does not match any option (${[...optionIds].join(', ')}).`,
        );
      }
    }

    if (errors.length > 0 || !parsed.success) {
      const diag: StagedRowDiagnostic = {
        rowNumber,
        status: 'invalid',
        errors,
        rawPreview,
      };
      rows.push(diag);
      invalidRows.push(diag);
      return;
    }

    const q = parsed.data;
    const normPrompt = normalizePrompt(q.prompt);
    let duplicateReason: string | undefined;
    if (seenIds.has(q.questionId) || existingIds.has(q.questionId)) {
      duplicateReason = `Duplicate questionId "${q.questionId}"`;
    } else if (seenPrompts.has(normPrompt) || existingPrompts.has(normPrompt)) {
      duplicateReason = 'Duplicate question prompt already present';
    }

    seenIds.add(q.questionId);
    seenPrompts.add(normPrompt);

    if (duplicateReason) {
      const diag: StagedRowDiagnostic = {
        rowNumber,
        status: 'duplicate',
        question: q,
        duplicateReason,
        errors: [],
        rawPreview: q.prompt.slice(0, 90),
      };
      rows.push(diag);
      duplicateRows.push(diag);
      return;
    }

    const diag: StagedRowDiagnostic = {
      rowNumber,
      status: 'valid',
      question: q,
      errors: [],
      rawPreview: q.prompt.slice(0, 90),
    };
    rows.push(diag);
    validQuestions.push(q);
  });

  return {
    format,
    detectedTitle: meta?.title,
    detectedTopic: meta?.topic,
    totalRows: candidates.length,
    validQuestions,
    duplicateRows,
    invalidRows,
    rows,
  };
}

export async function stageQuestionFileImport(params: {
  readonly fileName: string;
  readonly textContent?: string;
  readonly arrayBuffer?: ArrayBuffer;
  readonly existingQuestions?: readonly MatchQuestionInput[];
}): Promise<StagedImportResult> {
  const lower = params.fileName.toLowerCase();
  const existing = params.existingQuestions ?? [];

  if (lower.endsWith('.xlsx')) {
    if (!params.arrayBuffer) {
      throw new Error('XLSX import requires binary workbook contents.');
    }
    const matrix = await parseXlsxRows(params.arrayBuffer);
    if (matrix.length < 2) {
      throw new Error('Workbook must contain a header row and at least 1 question row.');
    }
    const [headers, ...dataRows] = matrix;
    const candidates = dataRows.slice(0, 500).map((r, i) => buildQuestionFromTabularRow(headers, r, i));
    return stageCandidates('xlsx', candidates, existing, {
      title: params.fileName.replace(/\.xlsx$/i, ''),
      topic: 'Imported XLSX',
    });
  }

  if (lower.endsWith('.csv')) {
    const text = params.textContent ?? (params.arrayBuffer ? new TextDecoder().decode(params.arrayBuffer) : '');
    const matrix = parseCsvRows(text);
    if (matrix.length < 2) {
      throw new Error('CSV file must contain a header row and at least 1 question row.');
    }
    const [headers, ...dataRows] = matrix;
    const candidates = dataRows.slice(0, 500).map((r, i) => buildQuestionFromTabularRow(headers, r, i));
    return stageCandidates('csv', candidates, existing, {
      title: params.fileName.replace(/\.csv$/i, ''),
      topic: 'Imported CSV',
    });
  }

  // Default: JSON
  const text = params.textContent ?? (params.arrayBuffer ? new TextDecoder().decode(params.arrayBuffer) : '');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('File is not valid JSON.');
  }

  const rootObj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const candidateObj =
    rootObj && rootObj.pack && typeof rootObj.pack === 'object' && !Array.isArray(rootObj.pack)
      ? (rootObj.pack as Record<string, unknown>)
      : rootObj;

  const list = Array.isArray(raw)
    ? raw
    : candidateObj && Array.isArray(candidateObj.questions)
      ? candidateObj.questions
      : null;

  if (!list || list.length === 0 || list.length > 500) {
    throw new Error('JSON file must contain between 1 and 500 questions.');
  }

  return stageCandidates('json', list, existing, {
    title:
      typeof candidateObj?.title === 'string' && candidateObj.title.trim()
        ? candidateObj.title.trim()
        : params.fileName.replace(/\.json$/i, ''),
    topic:
      typeof candidateObj?.topic === 'string' && candidateObj.topic.trim()
        ? candidateObj.topic.trim()
        : 'Imported JSON',
  });
}
