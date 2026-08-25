// ============================================================
// Unit tests for src/lib/exams/validation.ts - pure validators
// mirroring the migration 045 CHECK / UNIQUE constraints.
// ============================================================

import { describe, expect, it } from 'vitest';
import {
  MAX_MARKS_CEILING,
  SUBJECT_NAME_MAX,
  validateCreateExamInput,
  validateExamDate,
  validateExamName,
  validateMarkNumber,
  validateMaximumMarks,
  validateResultRecords,
  validateSubjectList,
} from './validation';

const SUBJECT_A = '11111111-1111-4111-8111-111111111111';
const SUBJECT_B = '22222222-2222-4222-8222-222222222222';
const ADMISSION = '33333333-3333-4333-8333-333333333333';

const validPayload = {
  name: 'Weekly Test 1',
  batch_id: '44444444-4444-4444-8444-444444444444',
  exam_date: '2026-09-01',
  subjects: [
    { name: 'English', maximum_marks: 100 },
    { name: 'Maths', maximum_marks: 150 },
  ],
};

describe('validateExamName', () => {
  it('accepts trimmed names and rejects missing/oversized ones', () => {
    expect(validateExamName('  Weekly Test ')).toBeNull();
    expect(validateExamName('')).toMatch(/required/);
    expect(validateExamName(null)).toMatch(/required/);
    expect(validateExamName('x'.repeat(SUBJECT_NAME_MAX + 1))).toMatch(
      /characters or fewer/,
    );
  });
});

describe('validateExamDate', () => {
  it('accepts real dates and rejects malformed or impossible ones', () => {
    expect(validateExamDate('2026-09-01')).toBeNull();
    expect(validateExamDate('01-09-2026')).toMatch(/YYYY-MM-DD/);
    expect(validateExamDate('2026-02-30')).toMatch(/valid date/);
    expect(validateExamDate(undefined)).toMatch(/required/);
  });
});

describe('validateMaximumMarks', () => {
  it('accepts positive values and rejects zero/negative/bad input', () => {
    expect(validateMaximumMarks(100)).toBeNull();
    expect(validateMaximumMarks('99.5')).toBeNull();
    expect(validateMaximumMarks(0)).toMatch(/greater than zero/);
    expect(validateMaximumMarks(-10)).toMatch(/greater than zero|cannot be negative/);
    expect(validateMaximumMarks(10.999)).toMatch(/two decimal places/);
    expect(validateMaximumMarks(MAX_MARKS_CEILING + 1)).toMatch(/too large/);
    expect(validateMaximumMarks('abc')).toMatch(/must be a number/);
  });
});

describe('validateMarkNumber', () => {
  it('allows zero for obtained marks but still enforces shape', () => {
    expect(validateMarkNumber(0, 'marks obtained', MAX_MARKS_CEILING)).toBeNull();
    expect(validateMarkNumber(-1, 'marks obtained', MAX_MARKS_CEILING)).toMatch(
      /cannot be negative/,
    );
    expect(validateMarkNumber('', 'marks obtained', MAX_MARKS_CEILING)).toMatch(
      /required/,
    );
  });
});

describe('validateSubjectList', () => {
  it('requires at least one subject', () => {
    expect(validateSubjectList(undefined)).toMatch(/at least one subject/);
    expect(validateSubjectList([])).toMatch(/at least one subject/);
  });

  it('rejects duplicate names case-insensitively', () => {
    const err = validateSubjectList([
      { name: 'Maths', maximum_marks: 100 },
      { name: '  maths ', maximum_marks: 50 },
    ]);
    expect(err).toMatch(/duplicate subject/i);
  });

  it('rejects invalid entries and accepts a clean list', () => {
    expect(
      validateSubjectList([{ name: '', maximum_marks: 100 }]),
    ).toMatch(/required/);
    expect(
      validateSubjectList([{ name: 'English', maximum_marks: 0 }]),
    ).toMatch(/greater than zero/);
    expect(validateSubjectList(validPayload.subjects)).toBeNull();
  });
});

describe('validateCreateExamInput', () => {
  it('accepts a complete payload', () => {
    expect(validateCreateExamInput(validPayload)).toBeNull();
  });

  it('surfaces field-level errors', () => {
    expect(validateCreateExamInput({ ...validPayload, name: '' })).toMatch(
      /required/,
    );
    expect(
      validateCreateExamInput({ ...validPayload, batch_id: 'nope' }),
    ).toMatch(/batch is required/);
    expect(
      validateCreateExamInput({ ...validPayload, exam_date: '2026-13-01' }),
    ).toMatch(/valid date/);
    expect(validateCreateExamInput(null)).toMatch(/missing/);
  });
});

describe('validateResultRecords', () => {
  const presentRecord = {
    admission_id: ADMISSION,
    absent: false,
    marks: { [SUBJECT_A]: 78, [SUBJECT_B]: 82 },
  };
  const absentRecord = { admission_id: ADMISSION, absent: true };

  it('accepts present records covering every subject', () => {
    expect(
      validateResultRecords([presentRecord], [SUBJECT_A, SUBJECT_B]),
    ).toBeNull();
  });

  it('accepts absent students with no marks', () => {
    expect(validateResultRecords([absentRecord], [SUBJECT_A])).toBeNull();
  });

  it('rejects duplicate student entries', () => {
    const err = validateResultRecords(
      [presentRecord, { ...presentRecord }],
      [SUBJECT_A, SUBJECT_B],
    );
    expect(err).toMatch(/duplicate result/i);
  });

  it('rejects negative marks', () => {
    expect(
      validateResultRecords(
        [
          {
            admission_id: ADMISSION,
            absent: false,
            marks: { [SUBJECT_A]: -5, [SUBJECT_B]: 10 },
          },
        ],
        [SUBJECT_A, SUBJECT_B],
      ),
    ).toMatch(/negative/);
  });

  it('rejects missing subjects and unknown subjects', () => {
    expect(
      validateResultRecords(
        [{ admission_id: ADMISSION, absent: false, marks: { [SUBJECT_A]: 5 } }],
        [SUBJECT_A, SUBJECT_B],
      ),
    ).toMatch(/missing marks/);
    expect(
      validateResultRecords(
        [
          {
            admission_id: ADMISSION,
            absent: false,
            marks: { [SUBJECT_A]: 5, [SUBJECT_B]: 5, extra: 1 },
          },
        ],
        [SUBJECT_A, SUBJECT_B],
      ),
    ).toMatch(/unknown subject/);
  });

  it('rejects absent students that carry marks', () => {
    expect(
      validateResultRecords(
        [
          {
            admission_id: ADMISSION,
            absent: true,
            marks: { [SUBJECT_A]: 5 },
          },
        ],
        [SUBJECT_A],
      ),
    ).toMatch(/absent student .* cannot have subject marks/i);
  });

  it('rejects empty payloads and non-boolean absent flags', () => {
    expect(validateResultRecords([], [SUBJECT_A])).toMatch(/empty/);
    expect(
      validateResultRecords([{ admission_id: ADMISSION, absent: 'yes' }], [
        SUBJECT_A,
      ]),
    ).toMatch(/true or false/);
  });
});