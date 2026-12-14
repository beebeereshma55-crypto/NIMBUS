import assert from 'node:assert/strict';
import test from 'node:test';
import { StudentIdSchema, RosterStudentIdSchema } from '../contracts/api';

test('student IDs accept seven numeric digits and the four approved letter prefixes', () => {
  for (const value of ['1234567', 'O123456', 'N123456', 'S123456', 'R123456', 'o123456', 'n123456', 's123456', 'r123456']) {
    assert.equal(StudentIdSchema.safeParse(value).success, true, value);
    assert.equal(RosterStudentIdSchema.safeParse(value).success, true, value);
  }
});

test('student IDs reject unsupported prefixes, malformed lengths, and non-digits', () => {
  for (const value of ['A123456', 'o123456', 'O12345', 'O1234567', '123456', '12345678', 'O12A456']) {
    assert.equal(StudentIdSchema.safeParse(value).success, false, value);
    assert.equal(RosterStudentIdSchema.safeParse(value).success, false, value);
  }
});
