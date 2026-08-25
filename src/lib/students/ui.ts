// ============================================================
// Student 360 overview — pure, unit-testable, no I/O.
//
// All metric derivation, activity-timeline generation and
// attention-rule evaluation lives here as total functions so they
// can be tested in isolation. The server aggregation layer
// (./overview.ts) and the typed API both build on these.
//
// Nothing here reads the database. Inputs are the row shapes
// already returned by the existing account-scoped services, so the
// overview never re-implements ownership or access control — it only
// *summarises* data those services have already scoped correctly.
// ============================================================

import type { AttendanceStatus } from '../attendance/validation'
import type { AttendanceHistoryRow } from '../attendance/service'
import type { ExamHistoryRow } from '../exams/service'
import type { PaymentRow } from '../fees/service'
import { sortPaymentsDesc } from '../fees/ui'

// ------------------------------------------------------------
// Attendance metrics
// ------------------------------------------------------------

export interface AttendanceMetricOverview {
  /** Whole-number percentage or null when there are no sessions. */
  percentage: number | null;
  total: number;
  present: number;
  absent: number;
  late: number;
  /** The most recent recorded session status (newest date). */
  latest: { status: AttendanceStatus; date: string } | null;
}

function toSafeStatus(value: string): AttendanceStatus {
  if (value === 'absent' || value === 'late') return value;
  return 'present';
}

/**
 * Summarise a student's attendance history into headline metrics.
 *
 * Percentage follows the existing attendance semantics — late counts
 * as attended — matching src/lib/attendance/ui.ts, and division by
 * zero is safe: an empty history yields `percentage: null` (never a
 * fake 0%). Unrecognised statuses are treated as present, mirroring
 * the attendance UI's normalizeStatus().
 */
export function summarizeAttendance(
  rows: readonly AttendanceHistoryRow[],
): AttendanceMetricOverview {
  let present = 0;
  let absent = 0;
  let late = 0;
  let latestStatus: AttendanceStatus = 'present';
  let latestDate: string | null = null;
  for (const row of rows) {
    const status = toSafeStatus(row.status);
    if (status === 'present') present += 1;
    if (status === 'absent') absent += 1;
    if (status === 'late') late += 1;
    if (latestDate === null || row.session_date > latestDate) {
      latestDate = row.session_date;
      latestStatus = status;
    }
  }
  const total = present + absent + late;
  return {
    percentage: total === 0 ? null : Math.round(((present + late) / total) * 100),
    total,
    present,
    absent,
    late,
    latest: latestDate === null ? null : { status: latestStatus, date: latestDate },
  };
}

// ------------------------------------------------------------
// Fees metrics
// ------------------------------------------------------------

export interface FeeLatestPayment {
  amount: number;
  date: string | null;
}

/**
 * Newest receipt for the "latest payment" call-out. Reuses the
 * existing sortPaymentsDesc (payment_date, then created_at); returns
 * null when the ledger is empty so the UI can say "No payments yet".
 */
export function latestPayment(
  payments: readonly PaymentRow[],
): FeeLatestPayment | null {
  const ordered = sortPaymentsDesc(payments);
  const newest = ordered[0];
  if (!newest) return null;
  return { amount: Number(newest.amount) || 0, date: newest.payment_date ?? null };
}

// ------------------------------------------------------------
// Exam metrics
// ------------------------------------------------------------

export interface ExamMetricOverview {
  /** Number of result rows recorded (attended + absent). */
  examsTaken: number;
  /** Mean of non-null percentages; null when none evaluate. */
  averagePercentage: number | null;
}

/**
 * Headline exam maths. Absent results and exams with a null
 * percentage (absent or zero-maximum) are excluded from the average —
 * a zero recorded score still counts, an absence tells us nothing.
 * Returns nulls (never NaN/0) when there is nothing to average.
 */
export function summarizeExams(rows: readonly ExamHistoryRow[]): ExamMetricOverview {
  let sum = 0;
  let count = 0;
  for (const row of rows) {
    if (!row.absent && row.percentage != null) {
      sum += row.percentage;
      count += 1;
    }
  }
  return {
    examsTaken: rows.length,
    averagePercentage: count === 0 ? null : Math.round(sum / count),
  };
}

// ------------------------------------------------------------
// Activity timeline
// ------------------------------------------------------------

export type ActivityType = 'admission' | 'attendance' | 'payment' | 'exam';

export interface StudentActivityItem {
  id: string;
  type: ActivityType;
  /** ISO-8601 timestamp the event belongs to (date-only -> midnight). */
  occurredAt: string;
  title: string;
  description?: string;
  /** Optional raw context (e.g. payment amount) for richer rendering. */
  metadata?: Record<string, unknown>;
}

export interface ActivitySource {
  /** Admission id — seeds stable ids on every child event. */
  admissionId: string | null;
  /** ISO timestamp of when the admission row was created. */
  createdAt?: string | null;
  /** Display name of the course for the "Admitted" event. */
  courseName?: string | null;
  attendance: readonly AttendanceHistoryRow[];
  payments: readonly PaymentRow[];
  exams: readonly ExamHistoryRow[];
}

export interface BuildActivityOptions {
  /** Most events to keep, newest first. Defaults to 15. */
  limit?: number;
  /** Money formatter used in payment titles. */
  formatMoney?: (amount: number) => string;
}
// ------------------------------------------------------------
// Activity timeline (continued) + attention rules
// ------------------------------------------------------------

function toParam(marked_at: string | undefined, session_date: string): string {
  return marked_at ? marked_at : `${session_date}T00:00:00.000Z`;
}

function toEpoch(value: string): number {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function defaultMoney(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}

function statusTitle(status: string): string {
  if (status === 'late') return 'Marked late';
  if (status === 'absent') return 'Marked absent';
  return 'Marked present';
}

function scoreTitle(percentage: number | null): string {
  if (percentage == null) return 'Result recorded';
  return `Scored ${percentage}%`;
}

/**
 * Build the unified recent-activity timeline from authoritative
 * existing events (admission created, attendance marks, payments,
 * exam results). Sources are never mutated. Returns a new array
 * sorted newest-first, trimmed to `limit` events.
 */
export function buildActivityTimeline(
  source: ActivitySource,
  options: BuildActivityOptions = {},
): StudentActivityItem[] {
  const limit = options.limit ?? 15;
  const money = options.formatMoney ?? defaultMoney;
  const items: StudentActivityItem[] = [];

  if (source.admissionId && source.createdAt) {
    items.push({
      id: `admission-${source.admissionId}`,
      type: 'admission',
      occurredAt: source.createdAt,
      title: 'Admission created',
      description: source.courseName
        ? `Enrolled in ${source.courseName}`
        : undefined,
    });
  }

  source.attendance.forEach((row, index) => {
    items.push({
      id: `attendance-${source.admissionId ?? 'student'}-${row.session_date}-${index}`,
      type: 'attendance',
      occurredAt: toParam(row.marked_at, row.session_date),
      title: statusTitle(row.status),
      description: row.session_date
        ? `Session on ${row.session_date}`
        : undefined,
      metadata: { status: row.status, session_date: row.session_date },
    });
  });

  source.payments.forEach((payment) => {
    items.push({
      id: `payment-${payment.id}`,
      type: 'payment',
      occurredAt: payment.created_at || `${payment.payment_date}T00:00:00.000Z`,
      title: `${money(Number(payment.amount) || 0)} received`,
      description: payment.payment_date
        ? `${payment.payment_date}${
            payment.reference_number ? ` · ${payment.reference_number}` : ''
          }`
        : undefined,
      metadata: { amount: payment.amount, method: payment.payment_method },
    });
  });

  source.exams.forEach((row) => {
    items.push({
      id: `exam-${row.exam_id}`,
      type: 'exam',
      occurredAt: `${row.exam_date}T00:00:00.000Z`,
      title: row.absent ? 'Absent' : scoreTitle(row.percentage),
      description: row.exam_name,
      metadata: {
        absent: row.absent,
        percentage: row.percentage,
        exam_name: row.exam_name,
      },
    });
  });

  // Newest first by timestamp; stable ties keep insertion order.
  return items
    .sort((a, b) => toEpoch(b.occurredAt) - toEpoch(a.occurredAt))
    .slice(0, limit);
}
// ------------------------------------------------------------
// Attention / health rules
// ------------------------------------------------------------

export type AttentionKind =
  | 'low_attendance'
  | 'fee_outstanding'
  | 'no_exam_data'
  | 'cancelled';

export type AttentionSeverity = 'high' | 'medium' | 'low';

export interface AttentionItem {
  kind: AttentionKind;
  severity: AttentionSeverity;
  title: string;
  description: string;
}

export interface AttentionInput {
  /** Admission lifecycle status: 'admitted' | 'cancelled'. */
  status: string;
  /** Null when no attendance has been recorded yet. */
  attendancePercentage: number | null;
  attendanceTotal: number;
  /** Remaining balance; > 0 means money is still due. */
  feeOutstanding: number;
  examsTaken: number;
}

/**
 * Rule-based "needs attention" flags. Transparent and conservative:
 *
 *   - cancelled admission        -> high (whole record closed)
 *   - attendance < 75%           -> high
 *   - outstanding fee > 0        -> medium
 *   - no exam results recorded   -> low
 *
 * A fully healthy student yields an empty list (no false positives)
 * and attention is never duplicated elsewhere on the dashboard.
 * Attendance/exam warnings are suppressed for cancelled admissions.
 */
export function deriveAttention(input: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = [];

  if (input.status === 'cancelled') {
    items.push({
      kind: 'cancelled',
      severity: 'high',
      title: 'Admission cancelled',
      description:
        'Fees, attendance and exam updates are closed for this record.',
    });
    return items;
  }

  if (input.attendancePercentage !== null && input.attendancePercentage < 75) {
    items.push({
      kind: 'low_attendance',
      severity: 'high',
      title: 'Low attendance',
      description: `${input.attendancePercentage}% across ${input.attendanceTotal} sessions — below the 75% mark.`,
    });
  }

  if (input.feeOutstanding > 0) {
    items.push({
      kind: 'fee_outstanding',
      severity: 'medium',
      title: 'Fee outstanding',
      description: 'A fee balance is pending against the total fee.',
    });
  }

  if (input.examsTaken === 0) {
    items.push({
      kind: 'no_exam_data',
      severity: 'low',
      title: 'No exam results yet',
      description: 'No results have been recorded to review performance.',
    });
  }

  return items;
}

