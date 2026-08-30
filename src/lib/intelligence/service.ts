// ============================================================
// Institute Intelligence service — Phase 11.
//
// Builds ONE account-scoped operational snapshot for the institute
// dashboard by composing the authoritative existing tables — never
// re-deriving their business math:
//
//   admissions              canonical student state + fee aggregates
//                           (migration 042 columns kept fresh by the
//                           record_student_payment RPC)
//   attendance_sessions     period window + day bucketing
//   attendance_records      marks (late counts as attended)
//   payments                ledger truth for collected-in-range
//   exam_events/results     authoritative totals saved at write time
//   automation_follow_ups   queue health (pending/overdue/failed)
//   automation_executions   failed-send history
//   automation_rules        the account's low-attendance threshold
//
// Architecture mirrors src/lib/students/overview.ts (Student 360):
// every query carries an explicit `.eq('account_id', accountId)` that
// comes from the authenticated server context, results are composed
// through the pure helpers in ./ui.ts, and lists handed to the UI are
// bounded snapshots rather than raw rows.
//
// TIME SCOPE CONTRACT
// -------------------
// CURRENT-STATE metrics (active students, balances, pending queue)
// are lifetime values. PERIOD metrics (collected, attendance, new
// admissions, exams, completions) are restricted to [start, end].
// Day boundaries are UTC midnights; DATE-column filters use the
// YYYY-MM-DD keys so bucketing is exact regardless of timezone.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { RANGE_DAYS, rangeLabel, type RangeKey } from './validation'
// Phase 10 owns the low-attendance semantics — reuse its constants
// rather than duplicating them (single source of truth).
import { DEFAULT_LOW_ATTENDANCE_THRESHOLD } from '../smart-followups/validation'
import { LOW_ATTENDANCE_MIN_SESSIONS } from '../smart-followups/triggers'
import type { AttendanceStatus } from '../attendance/validation'
// Phase 14: today's-class counts come from the schedule domain itself
// (single source of truth) rather than a duplicate query here.
import { getTodaySchedule } from '../schedule/service'
import type {
  AttentionIssue,
  AttentionStudentItem,
  IntelligenceActivityItem,
  InstituteOverview,
  OutstandingStudentItem,
  RecentExamItem,
  RecentPaymentItem,
} from './types'
import {
  attendancePercentage,
  averageExamPercentage,
  buildAttendanceSeries,
  buildCollectionsSeries,
  buildUtcDayKeys,
  collectionRate,
  mergeActivityItems,
  roundMoney,
  sortAttentionIssues,
} from './ui'

/** Bounded snapshot sizes — the dashboard renders at most these. */
const RECENT_PAYMENTS_LIMIT = 8
const OUTSTANDING_STUDENTS_LIMIT = 5
const RECENT_EXAMS_LIMIT = 5
const ATTENTION_STUDENTS_LIMIT = 8
const ACTIVITY_PER_KIND_LIMIT = 6
const ACTIVITY_TOTAL_LIMIT = 12
/** Fee-escalation window: an admission this old with NOTHING paid. */
export const FEE_ESCALATION_DAYS = 30

function throwDbError(what: string): never {
  throw new Error(`Failed to ${what}`)
}

/**
 * Narrow the admission's payment_status column to the canonical
 * three-value vocabulary the wire contract promises. Function-level
 * narrowing keeps the literal union intact for the response type.
 */
function canonicalPaymentStatus(
  value: string,
): OutstandingStudentItem['paymentStatus'] {
  if (value === 'paid' || value === 'partial') return value
  return 'pending'
}


/**
 * Supabase hands NUMERIC columns back as strings; normalise safely.
 * Local copy — the identical helper lives in the fees/exams services
 * (deliberate repo convention: no cross-domain runtime coupling for
 * three lines).
 */
function toNumber(value: unknown): number {
  const n = Number(value ?? 0)
  return Number.isFinite(n) ? n : 0
}

/**
 * PostgREST nests even many-to-one embeds as arrays. Every embed in
 * this module resolves through here so both shapes are handled.
 */
function embedFirst<T>(value: unknown): T | null {
  if (Array.isArray(value)) return (value[0] as T) ?? null
  return (value as T | null) ?? null
}

// ------------------------------------------------------------
// Row shapes (subset of columns each query selects)
// ------------------------------------------------------------

interface AdmissionSnapshotRow {
  id: string
  status: string
  admission_date: string
  total_fee: unknown
  amount_paid: unknown
  payment_status: string
  batch_id: string | null
  created_at: string
  contact?: { name?: string | null } | null
  batch?: { name?: string | null } | null
}

interface SessionRow {
  id: string
  batch_id: string
  attendance_date: string
}

interface RecordRow {
  session_id: string
  admission_id: string
  status: AttendanceStatus
}

interface PaymentRow {
  id: string
  admission_id: string
  amount: unknown
  payment_date: string
  payment_method: string
  created_at: string
}

interface ExamEventRow {
  id: string
  name: string
  exam_date: string
  status: string
  batch_id: string | null
}

interface ExamResultRow {
  exam_id: string
  absent: boolean
  total_obtained: unknown
  total_maximum: unknown
}

interface CompletedFollowUpRow {
  id: string
  title: string
  trigger_type: string
  admission_id: string
  completed_at: string | null
}

interface RuleRow {
  rule_key: string
  enabled: boolean
  threshold: number | null
}

// ------------------------------------------------------------
// Period helpers
// ------------------------------------------------------------

function utcDayKeyOf(d: Date): string {
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export interface PeriodWindow {
  /** ISO timestamp of the first included UTC midnight. */
  startIso: string
  /** YYYY-MM-DD of the first included day (DATE-column filter). */
  startKey: string
  /** YYYY-MM-DD of the last included day. */
  endKey: string
}

/**
 * Compute the inclusive reporting window for a preset range ending
 * today (UTC). Unit-tested directly with fixed clocks.
 */
export function computePeriodWindow(now: Date, days: number): PeriodWindow {
  const endStartOfDay = new Date(now)
  endStartOfDay.setUTCHours(0, 0, 0, 0)
  const start = new Date(endStartOfDay.getTime() - (days - 1) * 86_400_000)
  return {
    startIso: start.toISOString(),
    startKey: utcDayKeyOf(start),
    endKey: utcDayKeyOf(endStartOfDay),
  }
}

// ------------------------------------------------------------
// Main entry point
// ------------------------------------------------------------

export interface InstituteOverviewOptions {
  /** Preset range; defaults to the product default (30d). */
  range?: RangeKey
  /**
   * Clock injection for tests. Production callers omit it — the
   * snapshot is taken at request time.
   */
  now?: Date
}

/**
 * Build the institute-level intelligence snapshot for one account.
 *
 * Query plan (~11 statements, two parallel waves, zero N+1):
 *   wave 1 — independent reads: admissions, rules, sessions,
 *            payments, exam events, five indexed follow-up/exec
 *            counts;
 *   wave 2 — dependent reads: records for the period's sessions,
 *            results for the period's exams, batch names, recently
 *            completed follow-ups for the feed.
 *
 * All composition happens in memory over these bounded row sets;
 * PostgREST offers no GROUP BY and coaching-scale row counts make an
 * SQL RPC unnecessary (documented Phase 11 decision).
 */
export async function getInstituteOverview(
  db: SupabaseClient,
  accountId: string,
  options: InstituteOverviewOptions = {},
): Promise<InstituteOverview> {
  const range: RangeKey = options.range ?? '30d'
  const days = RANGE_DAYS[range]
  const now = options.now ?? new Date()
  const window = computePeriodWindow(now, days)

  // Fee-escalation cutoff: admissions dated on/before this key with
  // NOTHING paid are high-severity fee risk (deterministic rule).
  const escalationCutoffKey = utcDayKeyOf(
    new Date(now.getTime() - FEE_ESCALATION_DAYS * 86_400_000),
  )
  const nowIso = now.toISOString()

  // ----------------------------------------------------------
  // Wave 1 — independent reads (all account-scoped)
  // ----------------------------------------------------------
  const [
    admissionsRes,
    rulesRes,
    sessionsRes,
    paymentsRes,
    examEventsRes,
    fuPendingRes,
    fuOverdueRes,
    fuCompletedRes,
    fuFailedSendsRes,
    execFailedRes,
  ] = await Promise.all([
    db
      .from('admissions')
      .select(
        'id, status, admission_date, total_fee, amount_paid, payment_status, ' +
          'batch_id, created_at, contact:contacts(name), batch:batches(name)',
      )
      .eq('account_id', accountId)
      .order('created_at', { ascending: false }),
    db
      .from('automation_rules')
      .select('rule_key, enabled, threshold')
      .eq('account_id', accountId),
    db
      .from('attendance_sessions')
      .select('id, batch_id, attendance_date')
      .eq('account_id', accountId)
      .gte('attendance_date', window.startKey)
      .lte('attendance_date', window.endKey)
      .order('attendance_date', { ascending: true }),
    db
      .from('payments')
      .select(
        'id, admission_id, amount, payment_date, payment_method, created_at',
      )
      .eq('account_id', accountId)
      .gte('payment_date', window.startKey)
      .lte('payment_date', window.endKey)
      .order('payment_date', { ascending: false })
      .order('created_at', { ascending: false }),
    db
      .from('exam_events')
      .select('id, name, exam_date, status, batch_id')
      .eq('account_id', accountId)
      .gte('exam_date', window.startKey)
      .lte('exam_date', window.endKey)
      .order('exam_date', { ascending: false }),
    // Queue health — four cheap indexed counts + execution failures.
    db
      .from('automation_follow_ups')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('status', 'pending'),
    db
      .from('automation_follow_ups')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('status', 'pending')
      .lt('due_at', nowIso),
    db
      .from('automation_follow_ups')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('status', 'completed')
      .gte('completed_at', window.startIso),
    db
      .from('automation_follow_ups')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('status', 'pending')
      .eq('message_status', 'failed'),
    db
      .from('automation_executions')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('status', 'failed')
      .gte('created_at', window.startIso),
  ])

  if (admissionsRes.error) throwDbError('query admissions')
  if (rulesRes.error) throwDbError('query automation rules')
  if (sessionsRes.error) throwDbError('query attendance sessions')
  if (paymentsRes.error) throwDbError('query payments')
  if (examEventsRes.error) throwDbError('query exam events')

  const admissions = (admissionsRes.data ??
    []) as unknown as AdmissionSnapshotRow[]
  const rules = (rulesRes.data ?? []) as unknown as RuleRow[]
  const sessions = (sessionsRes.data ?? []) as unknown as SessionRow[]
  const payments = (paymentsRes.data ?? []) as unknown as PaymentRow[]
  const examEvents = (examEventsRes.data ?? []) as unknown as ExamEventRow[]

  // ----------------------------------------------------------
  // Wave 2 — reads that depend on wave-1 id lists
  // ----------------------------------------------------------
  const sessionIds = sessions.map((s) => s.id)
  const examIds = examEvents.map((e) => e.id)
  const examBatchIds = [
    ...new Set(
      examEvents
        .map((e) => e.batch_id)
        .filter((id): id is string => id !== null),
    ),
  ]

  const [recordsRes, resultsRes, batchesRes, completedFuRes] =
    await Promise.all([
      sessionIds.length > 0
        ? db
            .from('attendance_records')
            .select('session_id, admission_id, status')
            .eq('account_id', accountId)
            .in('session_id', sessionIds)
        : Promise.resolve({ data: [], error: null }),
      examIds.length > 0
        ? db
            .from('exam_event_results')
            .select('exam_id, absent, total_obtained, total_maximum')
            .eq('account_id', accountId)
            .in('exam_id', examIds)
        : Promise.resolve({ data: [], error: null }),
      examBatchIds.length > 0
        ? db
            .from('batches')
            .select('id, name')
            .eq('account_id', accountId)
            .in('id', examBatchIds)
        : Promise.resolve({ data: [], error: null }),
      db
        .from('automation_follow_ups')
        .select('id, title, trigger_type, admission_id, completed_at')
        .eq('account_id', accountId)
        .eq('status', 'completed')
        .gte('completed_at', window.startIso)
        .order('completed_at', { ascending: false })
        .limit(ACTIVITY_PER_KIND_LIMIT),
    ])

  if ((recordsRes as { error: unknown }).error) {
    throwDbError('query attendance records')
  }
  if ((resultsRes as { error: unknown }).error) {
    throwDbError('query exam results')
  }
  if ((batchesRes as { error: unknown }).error) throwDbError('query batches')
  if (completedFuRes.error) throwDbError('query completed follow-ups')

  const records = (recordsRes.data ?? []) as unknown as RecordRow[]
  const examResults = (resultsRes.data ?? []) as unknown as ExamResultRow[]
  const batchRows = (batchesRes.data ?? []) as unknown as Array<{
    id: string
    name: string | null
  }>
  const completedFollowUps = (completedFuRes.data ??
    []) as unknown as CompletedFollowUpRow[]

  const batchNamesById = new Map(
    batchRows.map((b) => [b.id, b.name ?? null] as const),
  )

  // ----------------------------------------------------------
  // Students — current-state counts + per-admission fee view
  // ----------------------------------------------------------
  let activeStudents = 0
  let cancelledStudents = 0
  let newInRange = 0
  let expectedTotal = 0
  let collectedTotal = 0

  interface ActiveStudentView {
    admission: AdmissionSnapshotRow
    outstanding: number
    totalFee: number
    paid: number
  }
  const activeByAdmissionId = new Map<string, ActiveStudentView>()

  for (const row of admissions) {
    if (row.status === 'cancelled') {
      cancelledStudents += 1
      continue
    }
    // Anything not explicitly 'cancelled' is an active enrollment —
    // the admissions service only ever writes 'admitted' here.
    activeStudents += 1
    const totalFee = toNumber(row.total_fee)
    const paid = toNumber(row.amount_paid)
    expectedTotal += totalFee
    collectedTotal += paid
    if (row.admission_date >= window.startKey && row.admission_date <= window.endKey) {
      newInRange += 1
    }
    activeByAdmissionId.set(row.id, {
      admission: row,
      totalFee,
      paid,
      outstanding: Math.max(totalFee - paid, 0),
    })
  }

  const studentNameOf = (row: AdmissionSnapshotRow): string | null =>
    embedFirst<{ name?: string | null }>(row.contact)?.name ?? null
  const studentBatchNameOf = (row: AdmissionSnapshotRow): string | null =>
    embedFirst<{ name?: string | null }>(row.batch)?.name ?? null

  // ----------------------------------------------------------
  // Attendance — period totals, daily buckets, per-student marks
  // ----------------------------------------------------------
  const sessionDateById = new Map(sessions.map((s) => [s.id, s.attendance_date]))
  const batchesWithSessions = new Set(sessions.map((s) => s.batch_id))
  const marksByDate = new Map<
    string,
    { present: number; late: number; absent: number }
  >()
  const marksByAdmission = new Map<
    string,
    { present: number; late: number; absent: number }
  >()
  let attPresent = 0
  let attLate = 0
  let attAbsent = 0

  for (const record of records) {
    const status =
      record.status === 'absent' || record.status === 'late'
        ? record.status
        : 'present'
    const date = sessionDateById.get(record.session_id)
    if (date !== undefined) {
      const dayBucket =
        marksByDate.get(date) ?? { present: 0, late: 0, absent: 0 }
      dayBucket[status] += 1
      marksByDate.set(date, dayBucket)
    }
    const studentBucket =
      marksByAdmission.get(record.admission_id) ??
      { present: 0, late: 0, absent: 0 }
    studentBucket[status] += 1
    marksByAdmission.set(record.admission_id, studentBucket)
    if (status === 'present') attPresent += 1
    else if (status === 'late') attLate += 1
    else attAbsent += 1
  }

  const attendancePct = attendancePercentage(attPresent, attLate, attAbsent)
  const dayKeys = buildUtcDayKeys(now, days)

  // The account's configured low-attendance floor (Phase 10 rule);
  // falls back to the product default when unset/disabled.
  const lowAttendanceRule = rules.find((r) => r.rule_key === 'low_attendance')
  const lowAttendanceThreshold =
    lowAttendanceRule?.enabled &&
    typeof lowAttendanceRule.threshold === 'number'
      ? lowAttendanceRule.threshold
      : DEFAULT_LOW_ATTENDANCE_THRESHOLD

  // Deterministic per-student rules over ACTIVE students only.
  const lowAttendanceStudents: AttentionStudentItem[] = []
  const outstandingAttentionStudents: AttentionStudentItem[] = []
  let highRiskFeeCount = 0

  for (const view of activeByAdmissionId.values()) {
    const marks = marksByAdmission.get(view.admission.id)
    const marked = marks ? marks.present + marks.late + marks.absent : 0
    const studentPct =
      marks && marked > 0
        ? attendancePercentage(marks.present, marks.late, marks.absent)
        : null

    // RULE low-attendance: needs LOW_ATTENDANCE_MIN_SESSIONS recorded
    // marks in the period (same minimum sample as Phase 10) and a
    // percentage strictly below the account's threshold.
    if (studentPct !== null && marked >= LOW_ATTENDANCE_MIN_SESSIONS) {
      if (studentPct < lowAttendanceThreshold) {
        lowAttendanceStudents.push({
          admissionId: view.admission.id,
          studentName: studentNameOf(view.admission),
          batchName: studentBatchNameOf(view.admission),
          issue: 'low_attendance',
          severity: 'high',
          attendancePercentage: studentPct,
        })
      }
    }

    // RULE fee-outstanding with escalation: any balance is medium;
    // a balance on an admission at least FEE_ESCALATION_DAYS old with
    // NOTHING ever paid escalates to high (reliable dates exist).
    if (view.outstanding > 0) {
      const escalated =
        view.paid === 0 &&
        view.totalFee > 0 &&
        view.admission.admission_date <= escalationCutoffKey
      if (escalated) highRiskFeeCount += 1
      outstandingAttentionStudents.push({
        admissionId: view.admission.id,
        studentName: studentNameOf(view.admission),
        batchName: studentBatchNameOf(view.admission),
        issue: 'fee_outstanding',
        severity: escalated ? 'high' : 'medium',
        outstandingAmount: view.outstanding,
      })
    }
  }

  // Worst attendance first — deterministic tie-break by admission id.
  lowAttendanceStudents.sort((a, b) => {
    const delta = (a.attendancePercentage ?? 0) - (b.attendancePercentage ?? 0)
    if (delta !== 0) return delta
    return a.admissionId < b.admissionId
      ? -1
      : a.admissionId > b.admissionId
        ? 1
        : 0
  })

  // RULE no-activity: active students whose batch held sessions inside
  // the period but who have ZERO marks in it. Students without a
  // batch can't be tracked — deliberately excluded, not guessed.
  let noActivityCount = 0
  for (const view of activeByAdmissionId.values()) {
    const batchId = view.admission.batch_id
    if (batchId === null) continue
    if (!batchesWithSessions.has(batchId)) continue
    if (!marksByAdmission.has(view.admission.id)) noActivityCount += 1
  }

  const outstandingStudents: OutstandingStudentItem[] = outstandingAttentionStudents
    .map((item) => {
      const view = activeByAdmissionId.get(item.admissionId)!
      return {
        admissionId: item.admissionId,
        studentName: item.studentName,
        batchName: item.batchName,
        outstanding: view.outstanding,
        paymentStatus: canonicalPaymentStatus(view.admission.payment_status),
      }
    })
    .sort((a, b) => b.outstanding - a.outstanding)
    .slice(0, OUTSTANDING_STUDENTS_LIMIT)

  // Combined per-student attention table: fee risk first (largest
  // balance / highest severity wins), then worst attendance for
  // students not already listed; hard-capped for the UI.
  const attentionStudents: AttentionStudentItem[] = [
    ...outstandingAttentionStudents.sort((a, b) => {
      if (a.severity !== b.severity) {
        return a.severity === 'high' ? -1 : b.severity === 'high' ? 1 : 0
      }
      return (b.outstandingAmount ?? 0) - (a.outstandingAmount ?? 0)
    }),
    ...lowAttendanceStudents.filter(
      (low) =>
        !outstandingAttentionStudents.some(
          (fee) => fee.admissionId === low.admissionId,
        ),
    ),
  ].slice(0, ATTENTION_STUDENTS_LIMIT)

  // ----------------------------------------------------------
  // Fees — ledger truth for the period + canonical current state
  // ----------------------------------------------------------
  const amountsByDate = new Map<string, number>()
  let collectedInRange = 0
  const recentPayments: RecentPaymentItem[] = []
  for (const payment of payments) {
    const amount = toNumber(payment.amount)
    collectedInRange += amount
    amountsByDate.set(
      payment.payment_date,
      (amountsByDate.get(payment.payment_date) ?? 0) + amount,
    )
    if (recentPayments.length < RECENT_PAYMENTS_LIMIT) {
      const admission = admissions.find((a) => a.id === payment.admission_id)
      recentPayments.push({
        id: payment.id,
        admissionId: payment.admission_id,
        studentName: admission ? studentNameOf(admission) : null,
        amount: roundMoney(amount),
        paymentDate: payment.payment_date,
        method: payment.payment_method,
      })
    }
  }
  collectedInRange = roundMoney(collectedInRange)

  // ----------------------------------------------------------
  // Exams — period events + authoritative result totals
  // ----------------------------------------------------------
  const recentExams: RecentExamItem[] = examEvents
    .slice(0, RECENT_EXAMS_LIMIT)
    .map((event) => ({
      id: event.id,
      name: event.name,
      examDate: event.exam_date,
      status: event.status,
      batchName:
        event.batch_id === null
          ? null
          : (batchNamesById.get(event.batch_id) ?? null),
    }))

  const resultsRecorded = examResults.length
  const absentCount = examResults.filter((r) => r.absent).length
  const averagePct = averageExamPercentage(
    examResults.map((r) => ({
      absent: r.absent,
      total_obtained:
        r.total_obtained == null ? null : toNumber(r.total_obtained),
      total_maximum: toNumber(r.total_maximum),
    })),
  )

  // ----------------------------------------------------------
  // Follow-ups — indexed counts straight from Phase 10 tables
  // ----------------------------------------------------------
  const pendingFollowUps = fuPendingRes.count ?? 0
  const overdueFollowUps = fuOverdueRes.count ?? 0
  const completedInRange = fuCompletedRes.count ?? 0
  const failedSends = fuFailedSendsRes.count ?? 0
  const failedExecutionsInRange = execFailedRes.count ?? 0

  // ----------------------------------------------------------
  // Attention Center — deterministic issues, most urgent first
  // ----------------------------------------------------------
  const issues: AttentionIssue[] = []

  if (lowAttendanceStudents.length > 0) {
    issues.push({
      key: 'low_attendance',
      severity: 'high',
      title: 'Low attendance',
      description: `${lowAttendanceStudents.length} active student${
        lowAttendanceStudents.length === 1 ? '' : 's'
      } below ${lowAttendanceThreshold}% in the last ${days} days.`,
      count: lowAttendanceStudents.length,
      href: '/students',
    })
  }

  if (outstandingAttentionStudents.length > 0) {
    issues.push({
      key: 'fee_outstanding',
      severity: highRiskFeeCount > 0 ? 'high' : 'medium',
      title: 'Outstanding fees',
      description:
        `${outstandingAttentionStudents.length} student${
          outstandingAttentionStudents.length === 1 ? '' : 's'
        } owe part of their course fee` +
        (highRiskFeeCount > 0
          ? ` — ${highRiskFeeCount} unpaid for over ${FEE_ESCALATION_DAYS} days.`
          : '.'),
      count: outstandingAttentionStudents.length,
      href: '/students',
    })
  }

  if (noActivityCount > 0) {
    issues.push({
      key: 'no_attendance_activity',
      severity: 'medium',
      title: 'No attendance activity',
      description: `${noActivityCount} enrolled student${
        noActivityCount === 1 ? '' : 's'
      } unmarked in every session held in the last ${days} days.`,
      count: noActivityCount,
      href: '/attendance',
    })
  }

  if (overdueFollowUps > 0) {
    issues.push({
      key: 'followups_overdue',
      severity: 'medium',
      title: 'Overdue follow-ups',
      description: `${overdueFollowUps} pending follow-up${
        overdueFollowUps === 1 ? ' has' : 's have'
      } passed its due time.`,
      count: overdueFollowUps,
      href: '/follow-up-queue',
    })
  }

  if (failedSends > 0) {
    issues.push({
      key: 'whatsapp_failed_sends',
      severity: 'medium',
      title: 'Failed WhatsApp sends',
      description: `${failedSends} follow-up${
        failedSends === 1 ? '' : 's'
      } could not deliver its WhatsApp message.`,
      count: failedSends,
      href: '/follow-up-queue',
    })
  }

  if (pendingFollowUps > 0) {
    issues.push({
      key: 'followups_pending',
      severity: 'low',
      title: 'Pending follow-ups',
      description: `${pendingFollowUps} follow-up${
        pendingFollowUps === 1 ? '' : 's'
      } waiting in the queue.`,
      count: pendingFollowUps,
      href: '/follow-up-queue',
    })
  }

  if (examEvents.length > 0 && resultsRecorded === 0) {
    issues.push({
      key: 'exam_results_missing',
      severity: 'low',
      title: 'Exam results missing',
      description: `${examEvents.length} exam${
        examEvents.length === 1 ? ' was' : 's were'
      } conducted but no results are recorded yet.`,
      count: examEvents.length,
      href: '/exams',
    })
  }

  if (failedExecutionsInRange > 0) {
    issues.push({
      key: 'automation_failures',
      severity: 'low',
      title: 'Automation failures',
      description: `${failedExecutionsInRange} automation execution${
        failedExecutionsInRange === 1 ? '' : 's'
      } failed in the last ${days} days.`,
      count: failedExecutionsInRange,
      href: '/automation-settings',
    })
  }

  // ----------------------------------------------------------
  // Recent activity — institute-level merged feed
  // ----------------------------------------------------------
  const admissionActivity: IntelligenceActivityItem[] = admissions
    .slice(0, ACTIVITY_PER_KIND_LIMIT)
    .map((row) => ({
      id: `admission-${row.id}`,
      kind: 'admission',
      text: `New admission: ${studentNameOf(row) ?? 'a student'}`,
      at: row.created_at,
      href: '/students',
    }))

  const paymentActivity: IntelligenceActivityItem[] = payments
    .slice(0, ACTIVITY_PER_KIND_LIMIT)
    .map((row) => {
      const admission = admissions.find((a) => a.id === row.admission_id)
      const who =
        admission !== undefined ? studentNameOf(admission) : null
      return {
        id: `payment-${row.id}`,
        kind: 'payment',
        text: `Fee payment from ${
          who ?? 'a student'
        }: ${toNumber(row.amount).toLocaleString('en-US')}`,
        at: row.created_at,
        href: '/students',
      }
    })

  const examActivity: IntelligenceActivityItem[] = examEvents
    .slice(0, ACTIVITY_PER_KIND_LIMIT)
    .map((event) => ({
      id: `exam-${event.id}`,
      kind: 'exam',
      text: `Exam conducted: "${event.name}"`,
      at: new Date(`${event.exam_date}T00:00:00.000Z`).toISOString(),
      href: '/exams',
    }))

  const followUpActivity: IntelligenceActivityItem[] = completedFollowUps
    .filter((row) => row.completed_at !== null)
    .map((row) => ({
      id: `followup-${row.id}`,
      kind: 'followup',
      text: `Follow-up completed: ${row.title}`,
      at: row.completed_at as string,
      href: '/follow-up-queue',
    }))

  const period: IntelligencePeriodLike = {
    start: window.startIso,
    end: nowIso,
    label: rangeLabel(range),
    days,
  }

  // ----------------------------------------------------------
  // Phase 14: today's schedule — one bounded operational read so
  // the dashboard opens with immediate daily awareness. A failure
  // degrades to zero counts and never fails the snapshot.
  // ----------------------------------------------------------
  const todayKey = nowIso.slice(0, 10)
  let todaySchedule: InstituteOverview['todaySchedule'] = {
    date: todayKey,
    total: 0,
    scheduled: 0,
    completed: 0,
    cancelled: 0,
  }
  try {
    const todayClasses = await getTodaySchedule(db, accountId, todayKey)
    todaySchedule = {
      date: todayKey,
      total: todayClasses.length,
      scheduled: todayClasses.filter((c) => c.status === 'scheduled').length,
      completed: todayClasses.filter((c) => c.status === 'completed').length,
      cancelled: todayClasses.filter((c) => c.status === 'cancelled').length,
    }
  } catch {
    // keep the zeroed counts — the card simply reads "no classes today"
  }

  return {
    period,
    generatedAt: nowIso,
    todaySchedule,
    students: {
      active: activeStudents,
      cancelled: cancelledStudents,
      newInRange,
      lowAttendance: lowAttendanceStudents.length,
      noActivity: noActivityCount,
    },
    attendance: {
      percentage: attendancePct,
      present: attPresent,
      late: attLate,
      absent: attAbsent,
      total: attPresent + attLate + attAbsent,
      daily: buildAttendanceSeries(dayKeys, marksByDate),
    },
    fees: {
      expectedTotal: roundMoney(expectedTotal),
      collectedTotal: roundMoney(collectedTotal),
      outstanding: roundMoney(Math.max(expectedTotal - collectedTotal, 0)),
      collectionRate: collectionRate(expectedTotal, collectedTotal),
      collectedInRange,
      daily: buildCollectionsSeries(dayKeys, amountsByDate),
      recentPayments,
      outstandingStudents,
    },
    exams: {
      conducted: examEvents.length,
      resultsRecorded,
      absentCount,
      averagePercentage: averagePct,
      recent: recentExams,
    },
    followUps: {
      pending: pendingFollowUps,
      overdue: overdueFollowUps,
      completedInRange,
      failedSends,
      failedExecutionsInRange,
    },
    attention: sortAttentionIssues(issues),
    attentionStudents,
    activity: mergeActivityItems(
      [
        admissionActivity,
        paymentActivity,
        examActivity,
        followUpActivity,
      ],
      ACTIVITY_TOTAL_LIMIT,
    ),
  }
}

/** Local structural alias — avoids importing the type just to build it. */
type IntelligencePeriodLike = InstituteOverview['period']


