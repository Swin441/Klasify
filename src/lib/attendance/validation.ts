// ============================================================
// Attendance validation – pure, unit‑testable helpers.
//
// The attendance domain is intentionally tiny – three mutually exclusive
// status values and a strict ISO date.  The validation functions mimic the
// style used elsewhere in the repo: they accept `unknown` input, return
// `string | null` and never throw – callers decide how to surface
// errors.  They also reuse the UUID helper from `src/lib/deals/validation`.
//
// The implementation is deliberately lightweight to keep the compile
// time and SQL security guarantees simple.
// ============================================================
import { isValidUuid } from '@/lib/deals/validation'

/**
 * Attendance status values – represents the records stored in the
 * database (but is **NOT** a Postgres ENUM).  The type is a string
 * union which is the idiomatic way to express a small set of literal
 * values in TypeScript.
 */
export type AttendanceStatus = 'present' | 'absent' | 'late'

/**
 * Read‑only array of the three valid status strings.  The constant is
 * useful for enum‑style validation and for tests that rely on a list
 * of accepted values.
 */
export const ATTENDANCE_STATUSES: readonly AttendanceStatus[] = ['present', 'absent', 'late']

/**
 * Predicate – true if the value is one of the allowed status strings.
 */
export function isAttendanceStatus(value: unknown): value is AttendanceStatus {
  return typeof value === 'string' && ATTENDANCE_STATUSES.includes(value as AttendanceStatus)
}

/**
 * Validate a status input.  Returns `null` if the value is a valid
 * attendance status, otherwise a short error message.
 */
export function validateAttendanceStatus(value: unknown): string | null {
  if (value == null) return 'status is required'
  if (!isAttendanceStatus(value)) {
    return `status must be one of: ${ATTENDANCE_STATUSES.join(', ')}`
  }
  return null
}

/**
 * Validate an ISO YYYY‑MM‑DD date string.
 *
 * - If `required` is true (default) an empty value triggers a
 *   "date is required" error.
 * - The string must match the regex `^\d{4}-\d{2}-\d{2}$`.
 * - The date is verified against JavaScript's Date constructor and
 *   the individual components to guard against values such as
 *   `2026-02-30`.
 * - A `Date` instance or timestamp is **not** accepted – the function
 *   expects a plain string.
 */
export function validateAttendanceDate(value: unknown, required = true): string | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) {
    return required ? 'date is required' : null
  }
  if (typeof value !== 'string') {
    return 'date must be a string'
  }
  const dateStr = value
  const isoRegex = /^\d{4}-\d{2}-\d{2}$/
  if (!isoRegex.test(dateStr)) {
    return 'date must be YYYY-MM-DD'
  }
  const [y, m, d] = dateStr.split('-').map(Number)
  // Use UTC to avoid timezone drift, ensuring that the parsed date truly
  // matches the provided calendar components.
  const utcDate = new Date(Date.UTC(y, m - 1, d))
  if (
    utcDate.getUTCFullYear() !== y ||
    utcDate.getUTCMonth() + 1 !== m ||
    utcDate.getUTCDate() !== d
  ) {
    return 'date must be a valid date'
  }
  return null
}

/**
 * Input shape used by `attendance_records` – an admission's UUID and a
 * status.
 */
export interface AttendanceRecordInput {
  admission_id: string
  status: AttendanceStatus
}

/**
 * Validate a single attendance record.  The function checks that the
 * record is an object, the `admission_id` is a UUID, and the
 * `status` is valid.
 */
export function validateAttendanceRecord(record: unknown): string | null {
  if (record == null || typeof record !== 'object') {
    return 'record is missing'
  }
  const r = record as Record<string, unknown>
  const admissionId = r['admission_id']
  const status = r['status']
  if (!isValidUuid(admissionId)) {
    return 'admission_id must be a valid UUID'
  }
  if (validateAttendanceStatus(status) !== null) {
    return 'status must be one of: present, absent, late'
  }
  return null
}

/**
 * Validate the payload used to bulk‑save attendance for a session.
 *
 * Rules:
 * - `date` must be a valid ISO date.
 * - `records` must be a non‑empty array of `AttendanceRecordInput`.
 * - No duplicate `admission_id` values are allowed.
 */
export function validateAttendanceSaveInput(input: unknown): string | null {
  if (input == null || typeof input !== 'object') {
    return 'input is missing'
  }
  const i = input as Record<string, unknown>
  const date = i['date']
  const records = i['records']
  const dateErr = validateAttendanceDate(date)
  if (dateErr) return dateErr
  if (!Array.isArray(records)) {
    return 'records must be an array'
  }
  if (records.length === 0) {
    return 'records array cannot be empty'
  }
  const seen = new Set<string>()
  for (const rec of records) {
    const err = validateAttendanceRecord(rec)
    if (err) return err
    const row = rec as Record<string, unknown>
    const admission_id = String(row['admission_id'])
    if (seen.has(admission_id)) {
      return `duplicate admission_id ${admission_id}`
    }
    seen.add(admission_id)
  }
  return null
}
