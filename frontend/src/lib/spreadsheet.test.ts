import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCsvRows,
  serializeQuestionsToCsv,
  serializeQuestionsToXlsx,
  stageQuestionFileImport,
} from './spreadsheet';
import { STARTER_QUESTIONS } from './question-packs-store';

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
