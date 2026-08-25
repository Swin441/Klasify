// ============================================================
// Student 360 overview — unit tests for the pure helpers.
//
// These cover the metric derivation, activity-timeline generation
// and attention rules in src/lib/students/ui.ts. All functions are
// pure and side-effect free, so tests assert behaviour — not
// implementation details.
// ============================================================

import { describe, expect, it } from 'vitest'
import type { AttendanceHistoryRow } from '../attendance/service'
import type { ExamHistoryRow } from '../exams/service'
import type { PaymentRow } from '../fees/service'
import {
  buildActivityTimeline,
  deriveAttention,
  latestPayment,
  summarizeAttendance,
  summarizeExams,
  type ActivitySource,
} from './ui'

// ------------------------------------------------------------
// Fixtures
// ------------------------------------------------------------

function attendanceRow(
  session_date: string,
  status: AttendanceHistoryRow['status'],
  marked_at?: string,
): AttendanceHistoryRow {
  return {
    session_date,
    status,
    marked_at: marked_at ?? `${session_date}T09:00:00.000Z`,
  }
}

function paymentRow(
  id: string,
  amount: number,
  payment_date: string,
  created_at: string,
): PaymentRow {
  return {
    id,
    account_id: 'acct',
    admission_id: 'adm',
    amount,
    payment_date,
    payment_method: 'upi',
    reference_number: null,
    notes: null,
    created_at,
  }
}

function examRow(
  examId: string,
  examName: string,
  exam_date: string,
  percentage: number | null,
  absent = false,
): ExamHistoryRow {
  return {
    exam_id: examId,
    exam_name: examName,
    exam_date,
    batch_name: null,
    absent,
    total_obtained: percentage == null ? null : percentage,
    total_maximum: 100,
    percentage,
  }
}

function source(overrides: Partial<ActivitySource> = {}): ActivitySource {
  return {
    admissionId: 'adm-1',
    createdAt: '2026-01-03T09:00:00.000Z',
    courseName: 'NEET',
    attendance: [],
    payments: [],
    exams: [],
    ...overrides,
  }
}

// ------------------------------------------------------------
// Attendance metrics
// ------------------------------------------------------------

describe('summarizeAttendance', () => {
  it('returns a safe null percentage and zero totals for no records', () => {
    const result = summarizeAttendance([])
    expect(result.percentage).toBeNull()
    expect(result.total).toBe(0)
    expect(result.latest).toBeNull()
  })

  it('counts late as attended in the percentage', () => {
    const result = summarizeAttendance([
      attendanceRow('2026-02-01', 'present'),
      attendanceRow('2026-02-02', 'present'),
      attendanceRow('2026-02-03', 'absent'),
      attendanceRow('2026-02-04', 'late'),
    ])
    expect(result.total).toBe(4)
    expect(result.present).toBe(2)
    expect(result.absent).toBe(1)
    expect(result.late).toBe(1)
    // (present + late) / total = 3 / 4 = 75%
    expect(result.percentage).toBe(75)
  })

  it('never divides by zero', () => {
    expect(summarizeAttendance([]).percentage).toBeNull()
  })

  it('reports the newest session as the latest', () => {
    const result = summarizeAttendance([
      attendanceRow('2026-02-01', 'present'),
      attendanceRow('2026-02-05', 'absent'),
    ])
    expect(result.latest).toEqual({ status: 'absent', date: '2026-02-05' })
  })
})

// ------------------------------------------------------------
// Latest payment
// ------------------------------------------------------------

describe('latestPayment', () => {
  it('returns null when there are no payments', () => {
    expect(latestPayment([])).toBeNull()
  })

  it('returns the most recent receipt by date', () => {
    const payments = [
      paymentRow('p1', 1000, '2026-02-01', '2026-02-01T10:00:00.000Z'),
      paymentRow('p2', 500, '2026-02-10', '2026-02-10T10:00:00.000Z'),
    ]
    const result = latestPayment(payments)
    expect(result?.amount).toBe(500)
    expect(result?.date).toBe('2026-02-10')
  })
})

// ------------------------------------------------------------
// Exam metrics
// ------------------------------------------------------------

describe('summarizeExams', () => {
  it('returns nulls for no results', () => {
    const result = summarizeExams([])
    expect(result.examsTaken).toBe(0)
    expect(result.averagePercentage).toBeNull()
  })

  it('averages non-absent percentages and counts all exams', () => {
    const result = summarizeExams([
      examRow('e1', 'Test 1', '2026-01-10', 80),
      examRow('e2', 'Test 2', '2026-02-10', 90),
      examRow('e3', 'Test 3', '2026-03-10', null, true), // absent
    ])
    expect(result.examsTaken).toBe(3)
    expect(result.averagePercentage).toBe(85)
  })

  it('returns null average when every result is absent', () => {
    const result = summarizeExams([
      examRow('e1', 'Test 1', '2026-01-10', null, true),
    ])
    expect(result.examsTaken).toBe(1)
    expect(result.averagePercentage).toBeNull()
  })
})
// ------------------------------------------------------------
// Activity timeline
// ------------------------------------------------------------

describe('buildActivityTimeline', () => {
  it('combines all event types and sorts newest first', () => {
    const items = buildActivityTimeline(
      source({
        createdAt: '2026-01-03T09:00:00.000Z',
        attendance: [attendanceRow('2026-08-03', 'present')],
        payments: [
          paymentRow('p1', 2000, '2026-05-10', '2026-05-10T10:00:00.000Z'),
        ],
        exams: [examRow('e1', 'Mains Mock', '2026-07-01', 82)],
      }),
    )
    // Newest first: attendance (Aug 3) > exam (Jul 1) > payment
    // (May 10) > admission (Jan 3).
    expect(items).toHaveLength(4)
    expect(items[0].title).toBe('Marked present')
    expect(items[0].type).toBe('attendance')
    expect(items[1].title).toBe('Scored 82%')
    expect(items[1].type).toBe('exam')
    expect(items[2].title).toContain('2,000 received')
    expect(items[2].type).toBe('payment')
    expect(items[3]).toMatchObject({
      id: 'admission-adm-1',
      title: 'Admission created',
      type: 'admission',
    })
  })

  it('does not mutate the source arrays', () => {
    const attendance = [attendanceRow('2026-08-03', 'present')]
    const payments = [
      paymentRow('p-1', 2000, '2026-05-10', '2026-05-10T10:00:00.000Z'),
    ]
    const exams = [examRow('e-1', 'Test', '2026-07-01', 82)]
    const before = { attendance: [...attendance], payments: [...payments], exams: [...exams] }
    buildActivityTimeline(source({ attendance, payments, exams }))
    expect({ attendance, payments, exams }).toEqual(before)
  })

  it('respects the activity limit', () => {
    const attendance = ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04'].map(
      (d) => attendanceRow(d, 'present'),
    )
    const items = buildActivityTimeline(source({ attendance }), { limit: 3 })
    expect(items).toHaveLength(3)
    expect(items[0].occurredAt).toContain('2026-01-04')
  })
})

// ------------------------------------------------------------
// Attention rules
// ------------------------------------------------------------

describe('deriveAttention', () => {
  const base = {
    status: 'admitted',
    attendancePercentage: 80,
    attendanceTotal: 10,
    feeOutstanding: 0,
    examsTaken: 3,
  }

  it('a healthy student produces no unnecessary alerts', () => {
    expect(deriveAttention(base)).toEqual([])
  })

  it('flags low attendance below 75%', () => {
    const items = deriveAttention({
      ...base,
      attendancePercentage: 60,
      attendanceTotal: 5,
    })
    expect(items.some((i) => i.kind === 'low_attendance')).toBe(true)
    expect(items.some((i) => i.severity === 'high')).toBe(true)
  })

  it('flags an outstanding fee', () => {
    const items = deriveAttention({ ...base, feeOutstanding: 1000 })
    expect(items.some((i) => i.kind === 'fee_outstanding')).toBe(true)
  })

  it('flags missing exam data', () => {
    const items = deriveAttention({ ...base, examsTaken: 0 })
    expect(items.some((i) => i.kind === 'no_exam_data')).toBe(true)
  })

  it('a cancelled admission only surfaces a cancellation alert', () => {
    const items = deriveAttention({ ...base, status: 'cancelled' })
    expect(items).toHaveLength(1)
    expect(items[0].kind).toBe('cancelled')
    expect(items[0].severity).toBe('high')
  })
})