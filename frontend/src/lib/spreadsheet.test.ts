import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_XLSX_FILE_BYTES,
  MAX_XLSX_ZIP_ENTRIES,
  parseCsvRows,
  serializeQuestionsToCsv,
  serializeQuestionsToXlsx,
  stageQuestionFileImport,
} from './spreadsheet';
import { STARTER_QUESTIONS } from './question-packs-store';

async function deflateRaw(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  const writeDone = writer.write(copy).then(() => writer.close());
  const reader = cs.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await writeDone;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function buildSyntheticZip(
  entries: ReadonlyArray<{
    readonly name: string;
    readonly data: Uint8Array;
    readonly method: 0 | 8;
    readonly declaredUncompressedSize?: number;
  }>,
  overrideEntryCount?: number,
): ArrayBuffer {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const uncompressedSize = entry.declaredUncompressedSize ?? entry.data.byteLength;

    const lh = new Uint8Array(30 + nameBytes.length);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034b50, true);
    lhv.setUint16(4, 20, true);
    lhv.setUint16(8, entry.method, true);
    lhv.setUint32(18, entry.data.byteLength, true);
    lhv.setUint32(22, uncompressedSize, true);
    lhv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);
    localParts.push(lh, entry.data);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(10, entry.method, true);
    cdv.setUint32(20, entry.data.byteLength, true);
    cdv.setUint32(24, uncompressedSize, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    centralParts.push(cd);

    offset += lh.length + entry.data.byteLength;
  }

  const cdOffset = offset;
  const cdSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const eocdv = new DataView(eocd.buffer);
  eocdv.setUint32(0, 0x06054b50, true);
  eocdv.setUint16(8, overrideEntryCount ?? entries.length, true);
  eocdv.setUint16(10, overrideEntryCount ?? entries.length, true);
  eocdv.setUint32(12, cdSize, true);
  eocdv.setUint32(16, cdOffset, true);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let ptr = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, ptr);
    ptr += part.length;
  }
  return out.buffer;
}

test('CSV parser handles quoted commas, escaped quotes, and CRLF newlines', () => {
  const csv = [
    'questionId,prompt,optionA,optionB,correctOptionId,timeLimitSec,basePoints,explanation',
    'q_001,"Which is ""fast"", reliable?",Alpha,Beta,a,60,500,"Yes, fast"',
  ].join('\r\n');
  const rows = parseCsvRows(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[1][1], 'Which is "fast", reliable?');
  assert.equal(rows[1][7], 'Yes, fast');
});

test('CSV export and staged import round-trips cleanly and detects duplicates and invalid rows', async () => {
  const exported = serializeQuestionsToCsv(STARTER_QUESTIONS.slice(0, 2));
  const withIssues = [
    exported,
    // Duplicate prompt (10 columns matching CSV_HEADERS)
    'q_dup_001,"Which HTTP status code indicates that a resource was successfully created?",A,B,C,D,a,60,500,dup',
    // Invalid correctOptionId not in options (only 1 option provided)
    'q_bad_001,Broken question?,OnlyOne,,,,z,60,500,bad',
  ].join('\r\n');

  const staged = await stageQuestionFileImport({
    fileName: 'buildathon-round.csv',
    textContent: withIssues,
  });

  assert.equal(staged.format, 'csv');
  assert.equal(staged.totalRows, 4);
  assert.equal(staged.validQuestions.length, 2);
  assert.equal(staged.duplicateRows.length, 1);
  assert.equal(staged.invalidRows.length, 1);
  assert.match(staged.invalidRows[0].errors.join(' '), /options|correctOptionId/);
});

test('XLSX export and staged import round-trips cleanly via native ZIP/XML parser', async () => {
  const xlsxBytes = serializeQuestionsToXlsx(STARTER_QUESTIONS);
  const buffer = xlsxBytes.buffer.slice(
    xlsxBytes.byteOffset,
    xlsxBytes.byteOffset + xlsxBytes.byteLength,
  ) as ArrayBuffer;

  const staged = await stageQuestionFileImport({
    fileName: 'nimbus-finals.xlsx',
    arrayBuffer: buffer,
  });

  assert.equal(staged.format, 'xlsx');
  assert.equal(staged.invalidRows.length, 0);
  assert.equal(staged.duplicateRows.length, 0);
  assert.equal(staged.validQuestions.length, STARTER_QUESTIONS.length);
  assert.equal(staged.validQuestions[0].questionId, STARTER_QUESTIONS[0].questionId);
  assert.equal(staged.validQuestions[0].prompt, STARTER_QUESTIONS[0].prompt);
  assert.equal(staged.validQuestions[0].correctOptionId, STARTER_QUESTIONS[0].correctOptionId);
});

test('JSON staged import flags existing pack duplicates', async () => {
  const payload = JSON.stringify({
    format: 'NIMBUS_QUESTION_PACK_V1',
    pack: {
      title: 'CS Core',
      topic: 'Systems',
      questions: STARTER_QUESTIONS.slice(0, 2),
    },
  });

  const staged = await stageQuestionFileImport({
    fileName: 'cs-core.json',
    textContent: payload,
    existingQuestions: [STARTER_QUESTIONS[0]],
  });

  assert.equal(staged.detectedTitle, 'CS Core');
  assert.equal(staged.validQuestions.length, 1);
  assert.equal(staged.duplicateRows.length, 1);
  assert.equal(staged.invalidRows.length, 0);
});

test('XLSX importer rejects archives exceeding max ZIP entry count', async () => {
  const zip = buildSyntheticZip(
    [{ name: 'xl/worksheets/sheet1.xml', data: new Uint8Array([65]), method: 0 }],
    MAX_XLSX_ZIP_ENTRIES + 1,
  );
  await assert.rejects(
    () => stageQuestionFileImport({ fileName: 'too-many-entries.xlsx', arrayBuffer: zip }),
    /exceeding the 256-entry safety limit/,
  );
});

test('XLSX importer aborts high-ratio deflate ZIP bombs even with spoofed small header size', async () => {
  // 13 MiB of zeros compresses to ~13 KB via deflate-raw, exceeding the 12 MiB per-entry cap
  const bombPayload = new Uint8Array(13 * 1024 * 1024);
  const compressed = await deflateRaw(bombPayload);
  assert.ok(compressed.byteLength < 64 * 1024, 'Compressed bomb is tiny on disk');

  const bombZip = buildSyntheticZip([
    {
      name: 'xl/worksheets/sheet1.xml',
      data: compressed,
      method: 8,
      declaredUncompressedSize: 128, // Spoofed small header to verify streaming cap
    },
  ]);

  await assert.rejects(
    () => stageQuestionFileImport({ fileName: 'bomb.xlsx', arrayBuffer: bombZip }),
    /decompressed size limit/,
  );
});

test('XLSX importer rejects truncated, malformed, and oversized input buffers gracefully', async () => {
  await assert.rejects(
    () => stageQuestionFileImport({ fileName: 'empty.xlsx', arrayBuffer: new ArrayBuffer(0) }),
    /file is empty/,
  );

  await assert.rejects(
    () => stageQuestionFileImport({ fileName: 'short.xlsx', arrayBuffer: new ArrayBuffer(10) }),
    /truncated/,
  );

  await assert.rejects(
    () =>
      stageQuestionFileImport({
        fileName: 'huge.xlsx',
        arrayBuffer: new ArrayBuffer(MAX_XLSX_FILE_BYTES + 1),
      }),
    /file size limit/,
  );

  await assert.rejects(
    () =>
      stageQuestionFileImport({
        fileName: 'garbage.xlsx',
        arrayBuffer: new Uint8Array(64).buffer,
      }),
    /missing ZIP directory/,
  );
});

test('CSV and XLSX round-trip EXACT_MATCH questions with topic and acceptedAnswers', async () => {
  const mixed = [
    STARTER_QUESTIONS[0],
    {
      questionId: 'exact_001',
      orderIndex: 1,
      questionType: 'EXACT_MATCH' as const,
      topic: 'Storage',
      prompt: 'Name the embedded SQL engine in Cloudflare Durable Objects.',
      options: [],
      correctOptionId: 'SQLite',
      acceptedAnswers: ['SQLite', 'DO SQLite'],
      explanation: 'SQLite runs inside each DO.',
      timeLimitSec: 60,
      basePoints: 500,
    },
  ];

  const csv = serializeQuestionsToCsv(mixed);
  const stagedCsv = await stageQuestionFileImport({ fileName: 'mixed.csv', textContent: csv });
  assert.equal(stagedCsv.invalidRows.length, 0);
  assert.equal(stagedCsv.validQuestions.length, 2);
  assert.equal(stagedCsv.validQuestions[1].questionType, 'EXACT_MATCH');
  assert.equal(stagedCsv.validQuestions[1].topic, 'Storage');
  assert.deepEqual(stagedCsv.validQuestions[1].acceptedAnswers, ['SQLite', 'DO SQLite']);

  const xlsx = serializeQuestionsToXlsx(mixed);
  const stagedXlsx = await stageQuestionFileImport({
    fileName: 'mixed.xlsx',
    arrayBuffer: xlsx.buffer.slice(xlsx.byteOffset, xlsx.byteOffset + xlsx.byteLength) as ArrayBuffer,
  });
  assert.equal(stagedXlsx.invalidRows.length, 0);
  assert.equal(stagedXlsx.validQuestions.length, 2);
  assert.equal(stagedXlsx.validQuestions[1].questionType, 'EXACT_MATCH');
  assert.equal(stagedXlsx.validQuestions[1].correctOptionId, 'SQLite');
});
