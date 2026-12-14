import {
  isValidStudentId,
  normalizeStudentEntry,
  normalizeStudentId,
} from '../src/student-registry';

describe('Permanent Student Registry Normalization & Validation', () => {
  test('accepts 7-digit numeric IDs and O/N/S/R-prefixed 7-character Student IDs', () => {
    expect(normalizeStudentId(' 2300101 ')).toBe('2300101');
    expect(normalizeStudentId('o210123')).toBe('O210123');
    expect(normalizeStudentId('n220456')).toBe('N220456');
    expect(normalizeStudentId('s200789')).toBe('S200789');
    expect(normalizeStudentId('r240001')).toBe('R240001');

    expect(isValidStudentId('2300101')).toBe(true);
    expect(isValidStudentId('O210123')).toBe(true);
    expect(isValidStudentId('N220456')).toBe(true);
    expect(isValidStudentId('S200789')).toBe(true);
    expect(isValidStudentId('R240001')).toBe(true);
  });

  test('rejects class roll numbers, unsupported prefixes, and malformed IDs', () => {
    expect(isValidStudentId('42')).toBe(false);
    expect(isValidStudentId('04')).toBe(false);
    expect(isValidStudentId('A210123')).toBe(false);
    expect(isValidStudentId('O21012')).toBe(false);
    expect(isValidStudentId('O2101234')).toBe(false);
    expect(isValidStudentId('123456')).toBe(false);
    expect(isValidStudentId('12345678')).toBe(false);
  });

  test('keeps Student ID strictly separate from Class Roll Number during entry normalization', () => {
    const valid = normalizeStudentEntry({
      studentId: ' o210345 ',
      rollNumber: ' 17 ',
      fullName: '  Aarav   Sharma ',
      branch: '  CSE ',
      section: ' A ',
    });
    expect(valid).not.toBeNull();
    expect(valid?.studentId).toBe('O210345');
    expect(valid?.rollNumber).toBe('17');
    expect(valid?.fullName).toBe('Aarav Sharma');
    expect(valid?.branch).toBe('CSE');
    expect(valid?.section).toBe('A');

    // Roll number alone cannot substitute for Student ID
    expect(() =>
      normalizeStudentEntry({
        studentId: '17',
        rollNumber: '17',
        fullName: 'Missing Official ID',
      }),
    ).toThrow(/INVALID_STUDENT_ID:17/);

    // Missing name is rejected
    expect(() =>
      normalizeStudentEntry({
        studentId: 'O210345',
        fullName: '   ',
      }),
    ).toThrow(/INVALID_STUDENT_NAME:O210345/);
  });
});
