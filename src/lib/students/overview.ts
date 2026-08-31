// ============================================================
// Student 360 overview — server-side aggregation.
//
// Builds one strongly-typed `StudentOverview` for a single student
// (an account-scoped admission) by reusing the authoritative
// existing services rather than re-implementing their business
// logic:
//
//   - admissions:  getAdmission()          -> identity + academic
//   - fees:        getStudentFeeSummary() -> authoritative totals
//   - fees:        listStudentPayments()  -> recent receipts
//   - attendance:  getStudentHistory()    -> attendance metrics
//   - exams:       getStudentExamHistory()-> performance metrics
//
// All of these are account-scoped and ownership-enforced internally,
// so this layer never re-derives permissions. It re-combines those
// results through the pure helpers in ./ui.ts.
//
// The result powers GET /api/students/[admissionId]/overview.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { isValidUuid } from '../deals/validation'
import type { AttendanceStatus } from '../attendance/validation'
import {
  AdmissionNotFoundError,
  getAdmission,
} from '../admissions/service'
import {
  getStudentFeeSummary,
  listStudentPayments,
  type PaymentRow,
} from '../fees/service'
import { getStudentHistory } from '../attendance/service'
import {
  getStudentExamHistory,
  type ExamHistoryRow,
} from '../exams/service'
import { listSchedule } from '../schedule/service'
import type { ScheduledClassRow } from '../schedule/types'
import { todayLocalIsoDate } from '../admissions/ui'
import {
  buildActivityTimeline,
  deriveAttention,
  latestPayment,
  summarizeAttendance,
  summarizeExams,
  type AttentionItem,
  type StudentActivityItem,
} from './ui'

// ------------------------------------------------------------
// Errors
// ------------------------------------------------------------

export class OverviewValidationError extends Error {
  readonly status = 400 as const
  constructor(message: string) {
    super(message)
    this.name = 'OverviewValidationError'
  }
}

export class OverviewNotFoundError extends Error {
  readonly status = 404 as const
  constructor(message = 'Admission not found') {
    super(message)
    this.name = 'OverviewNotFoundError'
  }
}

// ------------------------------------------------------------
// Response contract
// ------------------------------------------------------------

export interface OverviewAttendance {
  percentage: number | null;
  total: number;
  present: number;
  absent: number;
  late: number;
  latest: { status: AttendanceStatus; date: string } | null;
  /**
   * Phase 15: the most recent scheduled class (today or earlier) for
   * the student's batch and its attendance state — 'pending' when the
   * student has no record yet (awaiting confirmation).
   */
  latestClass:
    | {
        classId: string;
        classDate: string;
        title: string | null;
        subject: string | null;
        status: AttendanceStatus | 'pending';
      }
    | null;
}

export interface OverviewFee {
  totalFee: number;
  totalPaid: number;
  outstanding: number;
  paymentStatus: 'pending' | 'partial' | 'paid';
  paymentCount: number;
  latestPayment: { amount: number; date: string | null } | null;
}

export interface OverviewExam {
  examsTaken: number;
  averagePercentage: number | null;
  latest: {
    examName: string;
    examDate: string;
    percentage: number | null;
    absent: boolean;
  } | null;
  best: { examName: string; percentage: number } | null;
}

export interface StudentOverview {
  student: {
    id: string;
    name: string | null;
    phone: string | null;
    email: string | null;
    status: string;
    admissionDate: string | null;
  };
  academic: {
    courseName: string | null;
    batchId: string | null;
    batchName: string | null;
    examName: string | null;
    counsellorName: string | null;
  };
  /** Phase 14: next 1-3 classes for the student's batch (lightweight ops context). */
  upcomingClasses: Array<
    Pick<
      ScheduledClassRow,
      'id' | 'class_date' | 'start_time' | 'subject' | 'topic' | 'title' | 'status'
    >
  >;
  attendance: OverviewAttendance;
  fees: OverviewFee;
  exams: OverviewExam;
  recentActivity: StudentActivityItem[];
  attention: AttentionItem[];
}
// ------------------------------------------------------------
// Aggregation helpers
// ------------------------------------------------------------

function bestExam(rows: readonly ExamHistoryRow[]): OverviewExam['best'] {
  let best: OverviewExam['best'] = null;
  for (const row of rows) {
    if (row.absent || row.percentage == null) continue;
    if (!best || row.percentage > best.percentage) {
      best = { examName: row.exam_name, percentage: row.percentage };
    }
  }
  return best;
}

function latestExam(rows: readonly ExamHistoryRow[]): OverviewExam['latest'] {
  const newest = rows[0];
  if (!newest) return null;
  return {
    examName: newest.exam_name,
    examDate: newest.exam_date,
    percentage: newest.percentage,
    absent: newest.absent,
  };
}

/**
 * Build the single overview object for one student.
 *
 * The account derives from the authenticated session (the caller,
 * never the client). A foreign or unknown admission surfaces as
 * OverviewNotFoundError (404) — enforced by getAdmission, which never
 * leaks whether the id exists.
 */
export async function getStudentOverview(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
): Promise<StudentOverview> {
  if (!isValidUuid(admissionId)) {
    throw new OverviewValidationError('admission ID must be a valid UUID')
  }

  // Ownership boundary — the admission must belong to this account.
  let admission: Awaited<ReturnType<typeof getAdmission>>
  try {
    admission = await getAdmission(db, accountId, admissionId)
  } catch (error) {
    if (error instanceof AdmissionNotFoundError) {
      throw new OverviewNotFoundError()
    }
    throw error
  }
  const id = admission.id

  // Authoritative sub-domain overviews — all reuse existing services.
  const feeSummary = await getStudentFeeSummary(db, accountId, id)
  const payments: readonly PaymentRow[] = await listStudentPayments(db, accountId, id)
  const attendanceRows = await getStudentHistory(db, accountId, id)
  const examRows: readonly ExamHistoryRow[] = await getStudentExamHistory(db, accountId, id)

  // Phase 14: lightweight "next classes" context for the student's
  // batch — bounded to 3 scheduled classes from today onwards. Purely
  // informational: a schedule failure must never fail the overview.
  let upcomingClasses: StudentOverview['upcomingClasses'] = []
  if (admission.batch?.id) {
    try {
      const rows = await listSchedule(db, accountId, {
        from: todayLocalIsoDate(),
        batchId: admission.batch.id,
        status: 'scheduled',
      })
      upcomingClasses = rows.slice(0, 3).map((row) => ({
        id: row.id,
        class_date: row.class_date,
        start_time: row.start_time,
        subject: row.subject,
        topic: row.topic,
        title: row.title,
        status: row.status,
      }))
    } catch {
      upcomingClasses = []
    }
  }

  // Phase 15: the student's most recent scheduled class (today or
  // earlier) and their attendance state for it. No record row means
  // 'pending' — the student has not confirmed yet. Informational only:
  // a schedule/attendance failure never fails the overview.
  let latestClass: StudentOverview['attendance']['latestClass'] = null
  if (admission.batch?.id) {
    try {
      const rows = await listSchedule(db, accountId, {
        to: todayLocalIsoDate(),
        batchId: admission.batch.id,
      })
      const last = [...rows].reverse().find((row) => row.status !== 'cancelled')
      if (last) {
        let status: AttendanceStatus | 'pending' = 'pending'
        if (last.attendance_session_id) {
          const { data: rec } = await db
            .from('attendance_records')
            .select('status')
            .eq('account_id', accountId)
            .eq('session_id', last.attendance_session_id)
            .eq('admission_id', id)
            .maybeSingle()
          if (rec) {
            const recStatus = (rec as { status: AttendanceStatus }).status
            if (recStatus === 'present' || recStatus === 'absent' || recStatus === 'late') {
              status = recStatus
            }
          }
        }
        latestClass = {
          classId: last.id,
          classDate: last.class_date,
          title: last.title,
          subject: last.subject,
          status,
        }
      }
    } catch {
      latestClass = null
    }
  }

  const attendance = summarizeAttendance(attendanceRows)
  const attendanceWithLatestClass: StudentOverview['attendance'] = {
    ...attendance,
    latestClass,
  }
  const exams = summarizeExams(examRows)
  const feeLatest = latestPayment(payments)
  const recentActivity = buildActivityTimeline({
    admissionId: id,
    createdAt: admission.created_at,
    courseName: admission.course?.name ?? null,
    attendance: attendanceRows,
    payments,
    exams: examRows,
  })
  const attention = deriveAttention({
    status: admission.status,
    attendancePercentage: attendance.percentage,
    attendanceTotal: attendance.total,
    feeOutstanding: feeSummary.outstanding,
    examsTaken: exams.examsTaken,
  })

  return {
    student: {
      id,
      name: admission.contact?.name ?? null,
      phone: admission.contact?.phone ?? null,
      email: admission.contact?.email ?? null,
      status: admission.status,
      admissionDate: admission.admission_date,
    },
    academic: {
      courseName: admission.course?.name ?? null,
      batchId: admission.batch?.id ?? null,
      batchName: admission.batch?.name ?? null,
      examName: admission.deal?.exam?.name ?? null,
      counsellorName: admission.counsellor_name ?? null,
    },
    upcomingClasses,
    attendance: attendanceWithLatestClass,
    fees: {
      totalFee: feeSummary.total_fee,
      totalPaid: feeSummary.total_paid,
      outstanding: feeSummary.outstanding,
      paymentStatus: feeSummary.payment_status,
      paymentCount: feeSummary.payment_count,
      latestPayment: feeLatest,
    },
    exams: {
      examsTaken: exams.examsTaken,
      averagePercentage: exams.averagePercentage,
      latest: latestExam(examRows),
      best: bestExam(examRows),
    },
    recentActivity,
    attention,
  }
}