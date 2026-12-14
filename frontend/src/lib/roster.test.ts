import assert from 'node:assert/strict';
import test from 'node:test';
import { stageStudentRosterImport } from './roster';

test('stageStudentRosterImport maps IDNO/ID Number distinctly from RNO/Roll Number and handles duplicates & blanks', async () => {
  // Synthetic CSE-format CSV
  const cseCsv = [
    'RNO,IDNO,STUDENTNAME,BRANCH,SECTION',
    '1,O229901,SYNTHETIC STUDENT ONE,CS,Section-1',
    '2,O229902,SYNTHETIC STUDENT TWO,CS,Section-1',
    '3,O229901,DUPLICATE STUDENT ONE,CS,Section-2',
    '4,12,BAD ROLL AS ID,CS,Section-2',
    '5,,,,',
  ].join('\r\n');

  const cseResult = await stageStudentRosterImport({
    fileName: 'CSE-STUDENTS-test.csv',
    textContent: cseCsv,
  });

  assert.equal(cseResult.validEntries.length, 2);
  assert.equal(cseResult.duplicateRows.length, 1);
  assert.equal(cseResult.invalidRows.length, 1);
  assert.equal(cseResult.skippedBlankRows, 1);
  assert.equal(cseResult.validEntries[0].studentId, 'O229901');
  assert.equal(cseResult.validEntries[0].rollNumber, '1');
  assert.equal(cseResult.validEntries[0].branch, 'CS');
  assert.match(cseResult.invalidRows[0].errors[0], /Roll Number/i);

  // Synthetic AIML-format CSV
  const aimlCsv = [
    'Roll Number,ID Number,Full Name',
    '1,o239905,SYNTHETIC AIML STUDENT',
    '2,,',
  ].join('\n');

  const aimlResult = await stageStudentRosterImport({
    fileName: 'AIML-STUDENTS-test.csv',
    textContent: aimlCsv,
  });
  assert.equal(aimlResult.validEntries.length, 1);
  assert.equal(aimlResult.validEntries[0].studentId, 'O239905');
  assert.equal(aimlResult.validEntries[0].rollNumber, '1');
  assert.equal(aimlResult.validEntries[0].branch, 'AIML');

  // All four campus prefixes are supported; unknown alphabetic prefixes are rejected.
  const prefixesCsv = [
    'IDNO,STUDENTNAME',
    'O123456,STUDENT O',
    'N123456,STUDENT N',
    'S123456,STUDENT S',
    'R123456,STUDENT R',
    '1234567,LEGACY NUMERIC',
    'A123456,INVALID PREFIX',
  ].join('\\n');
  const prefixes = await stageStudentRosterImport({ fileName: 'prefixes.csv', textContent: prefixesCsv });
  assert.deepEqual(prefixes.validEntries.map((entry) => entry.studentId), [
    'O123456', 'N123456', 'S123456', 'R123456', '1234567',
  ]);
  assert.equal(prefixes.invalidRows.length, 1);
});
