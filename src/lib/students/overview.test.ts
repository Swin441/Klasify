// ============================================================
// Student 360 overview — aggregation layer tests.
//
// getStudentOverview composes authoritative existing services into
// one typed snapshot. We mock the dependency services (admissions /
// fees / attendance / exams) to focus on the aggregation contract:
// ownership, metric correctness and safe empty/null states.
// ============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AdmissionDetailRow } from '../admissions/service'
import type { StudentFeeSummary } from '../fees/service'
import type { PaymentRow } from '../fees/service'
import type { AttendanceHistoryRow } from '../attendance/service'
import type { ExamHistoryRow } from '../exams/service'

// Mock the service boundary getStudentOverview depends on, keeping the
// real error classes so the 404 re-mapping logic is exercised.
const { getAdmission } = vi.hoisted(() => ({ getAdmission: vi.fn() }))
const { getStudentFeeSummary } = vi.hoisted(() => ({ getStudentFeeSummary: vi.fn() }))
const { listStudentPayments } = vi.hoisted(() => ({ listStudentPayments: vi.fn() }))
const { getStudentHistory } = vi.hoisted(() => ({ getStudentHistory: vi.fn() }))
const { getStudentExamHistory } = vi.hoisted(() => ({ getStudentExamHistory: vi.fn() }))
const { listSchedule } = vi.hoisted(() => ({ listSchedule: vi.fn() }))

vi.mock('../admissions/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../admissions/service')>()
  return { ...actual, getAdmission }
})
vi.mock('../fees/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../fees/service')>()
  return { ...actual, getStudentFeeSummary, listStudentPayments }
})
vi.mock('../attendance/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../attendance/service')>()
  return { ...actual, getStudentHistory }
})
vi.mock('../exams/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../exams/service')>()
  return { ...actual, getStudentExamHistory }
})
vi.mock('../schedule/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../schedule/service')>()
  return { ...actual, listSchedule }
})

import {
  AdmissionNotFoundError,
} from '../admissions/service'
import {
  OverviewNotFoundError,
  OverviewValidationError,
  getStudentOverview,
} from './overview'

const DB = {} as unknown as SupabaseClient
const ACCOUNT_ID = 'acct-1'
const ADMISSION_ID = 'a1eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'

function admission(): AdmissionDetailRow {
  return {
    id: ADMISSION_ID,
    account_id: ACCOUNT_ID,
    deal_id: 'deal-1',
    contact_id: 'c-1',
    course_id: 'co-1',
    batch_id: 'b-1',
    admission_date: '2026-01-03',
    total_fee: 50000,
    amount_paid: 30000,
    payment_status: 'partial',
    payment_date: '2026-02-10',
    payment_reference: null,
    status: 'admitted',
    counsellor_id: 'u-1',
    notes: null,
    created_by: 'u-1',
    created_at: '2026-01-03T09:00:00.000Z',
    updated_at: '2026-02-10T09:00:00.000Z',
    contact: {
      id: 'c-1',
      name: 'Aarav Sharma',
      phone: '9876543210',
      email: 'aarav@example.com',
    },
    course: { id: 'co-1', name: 'NEET Crash', fee: 50000, mode: 'offline' },
    batch: {
      id: 'b-1',
      name: 'NEET Morning',
      class_timing: null,
      start_date: null,
      end_date: null,
    },
    counsellor_name: 'Ms. Rao',
    deal: { id: 'deal-1', title: 'Aarav Sharma', exam: { id: 'x-1', name: 'NEET' } },
  }
}

function feeSummary(overrides: Partial<StudentFeeSummary> = {}): StudentFeeSummary {
  return {
    admission_id: ADMISSION_ID,
    student_name: 'Aarav Sharma',
    course_name: 'NEET Crash',
    batch_name: 'NEET Morning',
    total_fee: 50000,
    total_paid: 30000,
    outstanding: 20000,
    payment_count: 2,
    payment_status: 'partial',
    admission_status: 'admitted',
    ...overrides,
  }
}

function payment(id: string, amount: number, date: string): PaymentRow {
  return {
    id,
    account_id: ACCOUNT_ID,
    admission_id: ADMISSION_ID,
    amount,
    payment_date: date,
    payment_method: 'upi',
    reference_number: null,
    notes: null,
    created_at: `${date}T10:00:00.000Z`,
  }
}

function attendance(
  date: string,
  status: AttendanceHistoryRow['status'],
): AttendanceHistoryRow {
  return { session_date: date, status, marked_at: `${date}T09:00:00.000Z` }
}

function exam(
  id: string,
  name: string,
  date: string,
  percentage: number | null,
  absent = false,
): ExamHistoryRow {
  return {
    exam_id: id,
    exam_name: name,
    exam_date: date,
    batch_name: null,
    absent,
    total_obtained: percentage == null ? null : percentage,
    total_maximum: 100,
    percentage,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getAdmission.mockResolvedValue(admission())
  getStudentFeeSummary.mockResolvedValue(feeSummary())
  listStudentPayments.mockResolvedValue([
    payment('p2', 5000, '2026-02-10'),
    payment('p1', 25000, '2026-01-20'),
  ])
  getStudentHistory.mockResolvedValue([
    attendance('2026-02-10', 'present'),
    attendance('2026-02-08', 'absent'),
    attendance('2026-02-05', 'late'),
  ])
  getStudentExamHistory.mockResolvedValue([
    exam('e-3', 'Test 3', '2026-03-15', null, true),
    exam('e-2', 'Test 2', '2026-02-15', 80),
    exam('e-1', 'Test 1', '2026-01-15', 90),
  ])
  // Phase 14: schedule context is optional — empty by default.
  listSchedule.mockResolvedValue([])
})
describe('getStudentOverview', () => {
  it('validates the admission id before any work', async () => {
    await expect(
      getStudentOverview(DB, ACCOUNT_ID, 'not-a-uuid'),
    ).rejects.toBeInstanceOf(OverviewValidationError)
  })

  it('maps an ownership miss to OverviewNotFoundError', async () => {
    getAdmission.mockRejectedValue(new AdmissionNotFoundError('Admission not found'))
    await expect(
      getStudentOverview(DB, ACCOUNT_ID, ADMISSION_ID),
    ).rejects.toBeInstanceOf(OverviewNotFoundError)
  })

  it('builds the full snapshot for an owned student', async () => {
    const overview = await getStudentOverview(DB, ACCOUNT_ID, ADMISSION_ID)
    expect(overview.student.name).toBe('Aarav Sharma')
    expect(overview.student.phone).toBe('9876543210')
    expect(overview.academic.courseName).toBe('NEET Crash')
    expect(overview.academic.batchName).toBe('NEET Morning')
    expect(overview.academic.examName).toBe('NEET')
  })

  it('includes up to three upcoming classes for the student batch', async () => {
    listSchedule.mockResolvedValue([
      { id: 'sc-1', class_date: '2026-09-01', start_time: '17:00', subject: 'Physics', topic: 'Optics', title: null, status: 'scheduled' },
      { id: 'sc-2', class_date: '2026-09-02', start_time: '17:00', subject: 'Physics', topic: 'Waves', title: null, status: 'scheduled' },
      { id: 'sc-3', class_date: '2026-09-03', start_time: '17:00', subject: 'Physics', topic: 'Thermo', title: null, status: 'scheduled' },
      { id: 'sc-4', class_date: '2026-09-04', start_time: '17:00', subject: 'Physics', topic: 'Modern', title: null, status: 'scheduled' },
    ])
    const overview = await getStudentOverview(DB, ACCOUNT_ID, ADMISSION_ID)
    expect(listSchedule).toHaveBeenCalledWith(DB, ACCOUNT_ID, {
      from: expect.any(String),
      batchId: 'b-1',
      status: 'scheduled',
    })
    expect(overview.upcomingClasses).toHaveLength(3)
    expect(overview.upcomingClasses[0]).toEqual({
      id: 'sc-1',
      class_date: '2026-09-01',
      start_time: '17:00',
      subject: 'Physics',
      topic: 'Optics',
      title: null,
      status: 'scheduled',
    })
  })

  it('keeps upcoming classes empty when there is no batch or the schedule query fails', async () => {
    getAdmission.mockResolvedValue({ ...admission(), batch: null })
    const noBatch = await getStudentOverview(DB, ACCOUNT_ID, ADMISSION_ID)
    expect(noBatch.upcomingClasses).toEqual([])
    expect(listSchedule).not.toHaveBeenCalled()

    getAdmission.mockResolvedValue(admission())
    listSchedule.mockRejectedValue(new Error('boom'))
    const failed = await getStudentOverview(DB, ACCOUNT_ID, ADMISSION_ID)
    expect(failed.upcomingClasses).toEqual([])
  })

  it('computes attendance metrics with late counted as attended', async () => {
    const overview = await getStudentOverview(DB, ACCOUNT_ID, ADMISSION_ID)
    // (present + late) / total = 2 / 3 = 67%
    expect(overview.attendance.total).toBe(3)
    expect(overview.attendance.present).toBe(1)
    expect(overview.attendance.absent).toBe(1)
    expect(overview.attendance.late).toBe(1)
    expect(overview.attendance.percentage).toBe(67)
  })

  it('produces a null attendance percentage when none exists', async () => {
    getStudentHistory.mockResolvedValue([])
    const overview = await getStudentOverview(DB, ACCOUNT_ID, ADMISSION_ID)
    expect(overview.attendance.percentage).toBeNull()
    expect(overview.attendance.total).toBe(0)
  })

  it('reports the authoritative fee summary and latest payment', async () => {
    const overview = await getStudentOverview(DB, ACCOUNT_ID, ADMISSION_ID)
    expect(overview.fees.totalFee).toBe(50000)
    expect(overview.fees.totalPaid).toBe(30000)
    expect(overview.fees.outstanding).toBe(20000)
    expect(overview.fees.paymentStatus).toBe('partial')
    expect(overview.fees.paymentCount).toBe(2)
    expect(overview.fees.latestPayment?.amount).toBe(5000)
    expect(overview.fees.latestPayment?.date).toBe('2026-02-10')
  })

  it('computes exam average from non-absent results', async () => {
    const overview = await getStudentOverview(DB, ACCOUNT_ID, ADMISSION_ID)
    expect(overview.exams.examsTaken).toBe(3)
    expect(overview.exams.averagePercentage).toBe(85) // (90 + 80) / 2
    expect(overview.exams.latest?.absent).toBe(true)
    expect(overview.exams.best).toEqual({ examName: 'Test 1', percentage: 90 })
  })

  it('keeps optional domains safe as empty/null states', async () => {
    getStudentHistory.mockResolvedValue([])
    listStudentPayments.mockResolvedValue([])
    getStudentExamHistory.mockResolvedValue([])
    const overview = await getStudentOverview(DB, ACCOUNT_ID, ADMISSION_ID)
    expect(overview.attendance.percentage).toBeNull()
    expect(overview.fees.latestPayment).toBeNull()
    expect(overview.exams.averagePercentage).toBeNull()
    expect(overview.recentActivity).toBeInstanceOf(Array)
    expect(overview.attention.some((a) => a.kind === 'no_exam_data')).toBe(true)
  })
})