import { describe, it, expect } from 'vitest'
import {
  AttendanceStatus,
  ATTENDANCE_STATUSES,
  isAttendanceStatus,
  validateAttendanceStatus,
  validateAttendanceDate,
  AttendanceRecordInput,
  validateAttendanceRecord,
  validateAttendanceSaveInput,
} from './validation'

// ---------------------------------------------------------------------------
// Basic status validation
// ---------------------------------------------------------------------------
describe('attendance status', () => {
  const valid: AttendanceStatus[] = ['present', 'absent', 'late']
  for (const s of valid) {
    it(`accepts '${s}'`, () => {
      expect(isAttendanceStatus(s)).toBeTruthy()
      expect(validateAttendanceStatus(s)).toBeNull()
    })
  }
  it('rejects invalid status', () => {
    expect(isAttendanceStatus('missing' as unknown as AttendanceStatus)).toBeFalsy()
    expect(validateAttendanceStatus('missing')).toMatch(/status must be one of/)
  })
  it('rejects null', () => {
    expect(validateAttendanceStatus(null)).toMatch(/status is required/)
  })
  it('rejects undefined', () => {
    expect(validateAttendanceStatus(undefined)).toMatch(/status is required/)
  })
})

// ---------------------------------------------------------------------------
// Date validation
// ---------------------------------------------------------------------------
describe('attendance date', () => {
  it('accepts a valid ISO date', () => {
    expect(validateAttendanceDate('2023-07-15')).toBeNull()
  })
  it('rejects malformed format', () => {
    expect(validateAttendanceDate('20230715')).toMatch(/YYYY-MM-DD/)
    expect(validateAttendanceDate('2023-7-5')).toMatch(/YYYY-MM-DD/)
  })
  it('rejects impossible calendar date', () => {
    expect(validateAttendanceDate('2024-02-30')).toMatch(/valid date/)
  })
  it('rejects empty required field', () => {
    expect(validateAttendanceDate('', true)).toMatch(/required/)
  })
  it('accepts empty when optional', () => {
    expect(validateAttendanceDate('', false)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Record validation
// ---------------------------------------------------------------------------
describe('attendance record', () => {
  const validRec: AttendanceRecordInput = {
    admission_id: '11111111-1111-4111-8111-111111111111',
    status: 'present',
  }
  it('accepts valid record', () => {
    expect(validateAttendanceRecord(validRec)).toBeNull()
  })
  it('rejects invalid UUID', () => {
    const rec = { ...validRec, admission_id: 'bad-uuid' }
    expect(validateAttendanceRecord(rec)).toMatch(/admission_id must be a valid UUID/)
  })
  it('rejects invalid status', () => {
    const rec = { ...validRec, status: 'missing' as unknown as AttendanceStatus }
    expect(validateAttendanceRecord(rec)).toMatch(/status must be one of/)
  })
  it('rejects missing record', () => {
    expect(validateAttendanceRecord(null)).toMatch(/record is missing/)
  })
})

// ---------------------------------------------------------------------------
// Batch save input validation
// ---------------------------------------------------------------------------
describe('attendance save input', () => {
  const base = {
    date: '2023-08-01',
    records: [
      { admission_id: '11111111-1111-4111-8111-111111111111', status: 'present' },
      { admission_id: '22222222-2222-4222-8222-222222222222', status: 'absent' },
    ],
  }
  it('accepts valid input', () => {
    expect(validateAttendanceSaveInput(base)).toBeNull()
  })
  it('rejects empty records array', () => {
    const inp = { ...base, records: [] }
    expect(validateAttendanceSaveInput(inp)).toMatch(/cannot be empty/)
  })
  it('rejects invalid record inside array', () => {
    const inp = { ...base, records: [{ ...base.records[0], status: 'missing' as unknown as AttendanceStatus }] }
    expect(validateAttendanceSaveInput(inp)).toMatch(/status must be one of/)
  })
  it('rejects duplicate admission_id', () => {
    const inp = { ...base, records: [base.records[0], base.records[0]] }
    expect(validateAttendanceSaveInput(inp)).toMatch(/duplicate admission_id/)
  })
})
