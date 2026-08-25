// ============================================================
// Exam & results validation - pure, unit-testable, no I/O.
//
// Validates the operational exam domain on top of the schema
// created by migration 045_exams_results.sql (exam_events +
// exam_event_subjects + exam_event_results + exam_event_marks).
//
// NOTE: distinct from the coaching CATALOG exams entity
// (src/lib/coaching, migration 041). This module governs test
// events assigned to batches with subjects and marks.
//
// Rules (mirroring the DB CHECKs / UNIQUE constraints, which remain
// the final boundary):
//   - exam name 1..200 chars after trim; batch_id a valid UUID;
//     exam_date a strict ISO YYYY-MM-DD calendar date
//   - at least one subject per exam; subject names unique within
//     an exam (case-insensitive); maximum_marks > 0, <= 2 decimals,
//     within NUMERIC(6,2)
//   - marks obtained: finite, >= 0, <= 2 decimals (the per-subject
//     maximum comparison needs DB context and lives in the service)
//   - one result entry per student per save payload
//   - absent students carry no subject marks; present students
//     must carry marks for every subject of the exam
//
// Every validator returns `null` when valid, or a human-readable
// error string - same convention as src/lib/fees/validation.ts.
// UUID checks reuse src/lib/deals/validation.
// ============================================================

import { isValidUuid } from '../deals/validation'

// ------------------------------------------------------------
// Limits - mirror migration 045 CHECK constraints.
// ------------------------------------------------------------

export const EXAM_NAME_MAX = 200;
export const SUBJECT_NAME_MAX = 200;
export const MAX_MARKS_CEILING = 9_999_999; // NUMERIC(6,2) upper bound

/** Status values stored on exam_events.status (migration 045). */
export const EXAM_STATUSES = ['scheduled', 'completed', 'cancelled'] as const;
export type ExamStatusValue = (typeof EXAM_STATUSES)[number];

/**
 * Validate an exam name: trimmed non-empty text within the DB limit.
 */
export function validateExamName(value: unknown): string | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) {
    return 'exam name is required';
  }
  if (typeof value !== 'string') return 'exam name must be text';
  if (value.trim().length > EXAM_NAME_MAX) {
    return `exam name must be ${EXAM_NAME_MAX} characters or fewer`;
  }
  return null;
}

/**
 * Validate a batch ID for exam creation - required UUID.
 */
export function validateBatchId(value: unknown): string | null {
  if (!isValidUuid(value)) return 'batch is required';
  return null;
}

/**
 * Validate an ISO YYYY-MM-DD exam date. Plain strings only; the
 * components are re-checked against Date so impossible dates such as
 * `2026-02-30` are rejected (same contract as fees/attendance dates).
 */
export function validateExamDate(value: unknown): string | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) {
    return 'exam date is required';
  }
  if (typeof value !== 'string') return 'exam date must be a string';
  const isoRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!isoRegex.test(value)) {
    return 'exam date must be YYYY-MM-DD';
  }
  const [y, m, d] = value.split('-').map(Number);
  // Use UTC to avoid timezone drift, ensuring the parsed date truly
  // matches the provided calendar components.
  const utcDate = new Date(Date.UTC(y, m - 1, d));
  if (
    utcDate.getUTCFullYear() !== y ||
    utcDate.getUTCMonth() + 1 !== m ||
    utcDate.getUTCDate() !== d
  ) {
    return 'exam date must be a valid date';
  }
  return null;
}

/**
 * Validate one subject name: trimmed non-empty within the DB limit.
 */
export function validateSubjectName(value: unknown): string | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) {
    return 'subject name is required';
  }
  if (typeof value !== 'string') return 'subject name must be text';
  if (value.trim().length > SUBJECT_NAME_MAX) {
    return `subject name must be ${SUBJECT_NAME_MAX} characters or fewer`;
  }
  return null;
}

/**
 * Numeric money-style check shared by maximum marks and marks
 * obtained: finite number (clean numeric strings accepted), >= 0,
 * at most two decimal places, within NUMERIC bounds. Zero is allowed
 * here because marks obtained may legitimately be zero; maximum
 * marks additionally require > 0 (checked by the caller).
 */
export function validateMarkNumber(
  value: unknown,
  field: string,
  ceiling: number,
): string | null {
  if (value === undefined || value === null || value === '') {
    return `${field} is required`;
  }
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n)) return `${field} must be a number`;
  if (n < 0) return `${field} cannot be negative`;
  if (Math.round(n * 100) !== Number((n * 100).toFixed(6))) {
    return `${field} can have at most two decimal places`;
  }
  if (n > ceiling) return `${field} is too large`;
  return null;
}

/**
 * Maximum marks for one subject: everything validateMarkNumber
 * enforces plus strictly positive.
 */
export function validateMaximumMarks(value: unknown): string | null {
  const base = validateMarkNumber(value, 'maximum marks', MAX_MARKS_CEILING);
  if (base) return base;
  const n =
    typeof value === 'number' ? value : Number(String(value).trim());
  if (n <= 0) return 'maximum marks must be greater than zero';
  return null;
}

// ------------------------------------------------------------
// Subject list & create-exam input
// ------------------------------------------------------------

/** One subject definition in a create-exam payload. */
export interface SubjectInput {
  name: unknown;
  maximum_marks: unknown;
}

/** Payload accepted by POST /api/exam-events. */
export interface CreateExamInput {
  batch_id?: unknown;
  name?: unknown;
  exam_date?: unknown;
  subjects?: unknown;
}

/**
 * Validate the subjects array for exam creation:
 *   - must be a non-empty array,
 *   - every entry needs a valid name and maximum_marks,
 *   - names must be unique after trim, case-insensitively
 *     (mirrors the DB's LOWER(name) unique index).
 * Returns `null` when valid, otherwise the first error found.
 */
export function validateSubjectList(subjects: unknown): string | null {
  if (!Array.isArray(subjects)) return 'at least one subject is required';
  if (subjects.length === 0) return 'at least one subject is required';

  const seen = new Set<string>();
  for (const entry of subjects) {
    if (entry == null || typeof entry !== 'object') {
      return 'each subject needs a name and maximum marks';
    }
    const s = entry as Record<string, unknown>;
    const nameError = validateSubjectName(s['name']);
    if (nameError) return nameError;
    const maxError = validateMaximumMarks(s['maximum_marks']);
    if (maxError) return maxError;
    const key = String(s['name']).trim().toLowerCase();
    if (seen.has(key)) {
      return `duplicate subject: ${String(s['name']).trim()}`;
    }
    seen.add(key);
  }
  return null;
}

/**
 * Composite validation for POST /api/exam-events. Returns `null`
 * when the payload is well-formed.
 */
export function validateCreateExamInput(input: unknown): string | null {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) {
    return 'input is missing';
  }
  const i = input as Record<string, unknown>;
  const nameError = validateExamName(i['name']);
  if (nameError) return nameError;
  const batchError = validateBatchId(i['batch_id']);
  if (batchError) return batchError;
  const dateError = validateExamDate(i['exam_date']);
  if (dateError) return dateError;
  return validateSubjectList(i['subjects']);
}

// ------------------------------------------------------------
// Save-results input
// ------------------------------------------------------------

/** Marks keyed by exam subject id -> raw value. */
export type SubjectMarksInput = Record<string, unknown>;

/** One student's result entry in a save-results payload. */
export interface ResultRecordInput {
  admission_id: unknown;
  absent: unknown;
  marks?: SubjectMarksInput;
}

/** Payload accepted by PUT /api/exam-events/[id]/results. */
export interface SaveExamResultsInput {
  results?: unknown;
}

/**
 * Structural validation of the save-results payload. The per-subject
 * MAXIMUM comparison needs the exam's subjects from the database and
 * therefore lives in the service layer; everything checkable without
 * I/O happens here:
 *
 *   - results must be a non-empty array of objects,
 *   - admission_id must be a valid UUID; duplicates rejected,
 *   - absent must be a boolean,
 *   - present students need a marks object covering EVERY expected
 *     subject id exactly once; absent students must provide none,
 *   - each mark passes validateMarkNumber (>= 0, <= 2 decimals).
 *
 * `expectedSubjectIds` comes from the exam row in the service; an
 * empty array is rejected because every exam has >= 1 subject.
 */
export function validateResultRecords(
  input: unknown,
  expectedSubjectIds: readonly string[],
): string | null {
  if (expectedSubjectIds.length === 0) {
    return 'this exam has no subjects';
  }
  if (!Array.isArray(input)) return 'results must be an array';
  if (input.length === 0) return 'results cannot be empty';

  const seenAdmissions = new Set<string>();
  for (const record of input) {
    if (record == null || typeof record !== 'object') {
      return 'each result needs an admission and marks';
    }
    const r = record as Record<string, unknown>;
    if (!isValidUuid(r['admission_id'])) {
      return 'admission_id must be a valid UUID';
    }
    const admissionId = String(r['admission_id']);
    if (seenAdmissions.has(admissionId)) {
      return `duplicate result for admission ${admissionId}`;
    }
    seenAdmissions.add(admissionId);

    if (typeof r['absent'] !== 'boolean') {
      return 'absent must be true or false';
    }

    const marks = r['marks'];
    if (r['absent'] === true) {
      // Absent students carry no subject marks.
      if (
        marks != null &&
        typeof marks === 'object' &&
        Object.keys(marks as Record<string, unknown>).length > 0
      ) {
        return `absent student ${admissionId} cannot have subject marks`;
      }
      continue;
    }

    if (marks == null || typeof marks !== 'object') {
      return `student ${admissionId} is missing subject marks`;
    }
    const markMap = marks as Record<string, unknown>;
    const providedKeys = new Set(Object.keys(markMap));
    for (const subjectId of expectedSubjectIds) {
      if (!providedKeys.has(subjectId)) {
        return `student ${admissionId} is missing marks for a subject`;
      }
      const markError = validateMarkNumber(
        markMap[subjectId],
        'marks obtained',
        MAX_MARKS_CEILING,
      );
      if (markError) {
        return `${markError} (admission ${admissionId})`;
      }
    }
    // Unknown/foreign subject keys are rejected outright.
    for (const key of providedKeys) {
      if (!expectedSubjectIds.includes(key)) {
        return `unknown subject in marks for admission ${admissionId}`;
      }
    }
  }
  return null;
}

/** Normalise one subject mark to a clean number. Caller validated first. */
export function normalizeMark(value: unknown): number {
  return Number(String(value).trim());
}