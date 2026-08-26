// ============================================================
// Smart follow-ups triggers — Phase 10.
//
// The ONLY module existing modules should call to react to an
// authoritative write. Each evaluator:
//
//   - runs AFTER the primary write has succeeded (callers integrate
//     it at the end of their API route / service success path),
//   - never throws for business reasons — outcomes are values; thrown
//     errors are infrastructure failures the caller logs and ignores
//     so automation can never break the primary operation,
//   - derives every dedupe key from STABLE authoritative identifiers
//     (attendance session id, exam event id, exact outstanding
//     balance, admission id), so re-saving the same event can never
//     duplicate work,
//   - reuses the authoritative read services (attendance history,
//     fee summary) instead of re-deriving their business math.
//
// Deliberately synchronous — no queues/cron in this MVP.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { getStudentHistory } from '../attendance/service';
import { getStudentFeeSummary } from '../fees/service';
import { summarizeAttendance } from '../students/ui';
import { runRuleForAdmission, type RuleRunOutcome } from './service';
import { DEFAULT_LOW_ATTENDANCE_THRESHOLD } from './validation';

/**
 * Low-attendance needs a meaningful sample before it means anything:
 * a single absent mark would fire alongside the absence alert on day
 * one. Four recorded sessions is the smallest honest signal.
 */
export const LOW_ATTENDANCE_MIN_SESSIONS = 4;

/**
 * Meaningful-state bucketing for repeat protection: percentage drops
 * are grouped into 5-point bands (75-79, 70-74, …). A student already
 * alerted inside a band won't re-fire until they drop into a LOWER
 * band or staff handle the open follow-up.
 */
export const LOW_ATTENDANCE_BUCKET_SIZE = 5;

// ------------------------------------------------------------
// Dedupe keys — stable, event-derived, human-readable.
// ------------------------------------------------------------

/** account + admission + attendance session (one per batch+date). */
export function absenceDedupeKey(
  accountId: string,
  admissionId: string,
  sessionId: string,
): string {
  return `attendance_absent:${accountId}:${admissionId}:${sessionId}`;
}

/** account + admission + configured threshold + 5-point state band. */
export function lowAttendanceDedupeKey(
  accountId: string,
  admissionId: string,
  threshold: number,
  bucket: number,
): string {
  return `low_attendance:${accountId}:${admissionId}:t${threshold}:b${bucket}`;
}

/**
 * account + admission + EXACT outstanding balance (paise-precise).
 * The key changes only when the balance actually moves, so partial
 * payments produce meaningful new reminders — not page-refresh spam.
 */
export function feeOutstandingDedupeKey(
  accountId: string,
  admissionId: string,
  outstanding: number,
): string {
  return `fee_outstanding:${accountId}:${admissionId}:${Math.round(outstanding * 100)}`;
}

/** account + admission — welcome fires once per admitted student. */
export function welcomeDedupeKey(
  accountId: string,
  admissionId: string,
): string {
  return `admission_welcome:${accountId}:${admissionId}`;
}

/** account + admission + exam event — re-saving marks stays silent. */
export function examResultDedupeKey(
  accountId: string,
  admissionId: string,
  examEventId: string,
): string {
  return `exam_result:${accountId}:${admissionId}:${examEventId}`;
}

// ------------------------------------------------------------
// Shared plumbing
// ------------------------------------------------------------

function throwTriggerError(what: string): never {
  throw new Error(`Failed to ${what}`);
}

/** Per-student outcome of one trigger evaluation pass. */
export interface AdmissionEvaluation {
  admissionId: string;
  result: RuleRunOutcome | { outcome: 'skipped_healthy' | 'skipped_insufficient_history' | 'skipped_no_outstanding' };
}

/** Cheap pre-check so disabled rules cost one query, not N history reads. */
async function isRuleEnabled(
  db: SupabaseClient,
  accountId: string,
  ruleKey: 'attendance_absent' | 'low_attendance' | 'fee_outstanding' | 'admission_welcome' | 'exam_result',
): Promise<boolean> {
  const { data, error } = await db
    .from('automation_rules')
    .select('enabled')
    .eq('account_id', accountId)
    .eq('rule_key', ruleKey)
    .maybeSingle();
  if (error) throwTriggerError('check the automation rules');
  const row = (data as { enabled: boolean } | null) ?? null;
  return !!row && row.enabled;
}

/** The account's configured low-attendance floor (default 75%). */
async function getLowAttendanceThreshold(
  db: SupabaseClient,
  accountId: string,
): Promise<number> {
  const { data, error } = await db
    .from('automation_rules')
    .select('threshold')
    .eq('account_id', accountId)
    .eq('rule_key', 'low_attendance')
    .maybeSingle();
  if (error) throwTriggerError('read the low attendance threshold');
  const row = (data as { threshold: number | null } | null) ?? null;
  const threshold = Number(row?.threshold);
  if (Number.isFinite(threshold) && threshold > 0) return threshold;
  return DEFAULT_LOW_ATTENDANCE_THRESHOLD;
}

// ------------------------------------------------------------
// Low attendance — reusable across the attendance save hook
// ------------------------------------------------------------

/**
 * Evaluate the low-attendance rule for a set of students using the
 * authoritative attendance history service. Students need at least
 * LOW_ATTENDANCE_MIN_SESSIONS recorded sessions before the rule can
 * fire; healthy percentages are skipped.
 */
export async function evaluateLowAttendanceForStudents(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  admissionIds: readonly string[],
): Promise<AdmissionEvaluation[]> {
  const unique = [...new Set(admissionIds.filter((id) => id))];
  if (unique.length === 0) return [];

  if (!(await isRuleEnabled(db, accountId, 'low_attendance'))) {
    return unique.map((admissionId) => ({
      admissionId,
      result: { outcome: 'disabled' as const },
    }));
  }

  const threshold = await getLowAttendanceThreshold(db, accountId);
  const evaluations: AdmissionEvaluation[] = [];

  for (const admissionId of unique) {
    // Authoritative rows via the existing attendance service (throws a
    // plain not-found for foreign/unknown admissions — ids here come
    // from already-validated rosters).
    const history = await getStudentHistory(db, accountId, admissionId);
    const summary = summarizeAttendance(history);

    if (
      summary.percentage === null ||
      summary.total < LOW_ATTENDANCE_MIN_SESSIONS
    ) {
      evaluations.push({
        admissionId,
        result: { outcome: 'skipped_insufficient_history' },
      });
      continue;
    }
    if (summary.percentage >= threshold) {
      evaluations.push({ admissionId, result: { outcome: 'skipped_healthy' } });
      continue;
    }

    // Meaningful-state banding: only a drop into a NEW lower band can
    // create a second alert for the same student.
    const bucket = Math.floor(summary.percentage / LOW_ATTENDANCE_BUCKET_SIZE);
    const result = await runRuleForAdmission(db, accountId, userId, {
      ruleKey: 'low_attendance',
      admissionId,
      dedupeKey: lowAttendanceDedupeKey(accountId, admissionId, threshold, bucket),
      title: 'Low attendance alert',
      description: `Attendance is ${summary.percentage}% — below the ${threshold}% threshold.`,
      context: {
        percentage: summary.percentage,
        total_sessions: summary.total,
        present: summary.present,
        absent: summary.absent,
        late: summary.late,
        threshold,
        bucket,
      },
    });
    evaluations.push({ admissionId, result });
  }

  return evaluations;
}

// ------------------------------------------------------------
// A. Attendance saved — absence follow-ups + low-attendance sweep
// ------------------------------------------------------------

export interface AttendanceRecordLike {
  admission_id: string;
  status: string;
}

/**
 * Called after saveAttendance() succeeds. Absent marks produce an
 * absence follow-up per (student × session); EVERY touched student is
 * then re-checked against the low-attendance rule because their
 * percentage just changed. Re-saving the same session is fully
 * idempotent through the execution dedupe keys.
 */
export async function evaluateAttendanceSaved(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  params: {
    sessionId: string;
    date: string;
    records: readonly AttendanceRecordLike[];
  },
): Promise<AdmissionEvaluation[]> {
  const records = params.records ?? [];
  const touchedIds = [...new Set(records.map((rec) => String(rec.admission_id)))];
  if (touchedIds.length === 0) return [];

  const evaluations: AdmissionEvaluation[] = [];

  const absentIds = [
    ...new Set(
      records
        .filter((rec) => rec.status === 'absent')
        .map((rec) => String(rec.admission_id)),
    ),
  ];

  if (absentIds.length > 0) {
    if (!(await isRuleEnabled(db, accountId, 'attendance_absent'))) {
      for (const admissionId of absentIds) {
        evaluations.push({ admissionId, result: { outcome: 'disabled' } });
      }
    } else {
      for (const admissionId of absentIds) {
        const result = await runRuleForAdmission(db, accountId, userId, {
          ruleKey: 'attendance_absent',
          admissionId,
          dedupeKey: absenceDedupeKey(accountId, admissionId, params.sessionId),
          title: 'Attendance: student marked absent',
          description: `Marked absent for the session on ${params.date}.`,
          context: {
            session_id: params.sessionId,
            session_date: params.date,
          },
        });
        evaluations.push({ admissionId, result });
      }
    }
  }

  // Low attendance over every touched student — marking someone
  // PRESENT also moves their percentage, so all of them re-check.
  evaluations.push(
    ...(await evaluateLowAttendanceForStudents(
      db,
      accountId,
      userId,
      touchedIds,
    )),
  );

  return evaluations;
}

// ------------------------------------------------------------
// B. Fee state changed — outstanding-balance reminder
// ------------------------------------------------------------

/**
 * Called after a payment write succeeds on EITHER authoritative path
 * (the Phase 6 ledger RPC or the legacy admissions payment endpoint).
 * Re-reads the authoritative summary; zero outstanding is a skip, not
 * an error. The exact balance is part of the dedupe key so each real
 * state change can remind once — page loads never call this.
 */
export async function evaluateFeeStateChanged(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  admissionId: string,
): Promise<AdmissionEvaluation> {
  const summary = await getStudentFeeSummary(db, accountId, admissionId);

  if (!(summary.outstanding > 0)) {
    return { admissionId, result: { outcome: 'skipped_no_outstanding' } };
  }

  if (!(await isRuleEnabled(db, accountId, 'fee_outstanding'))) {
    return { admissionId, result: { outcome: 'disabled' } };
  }

  const result = await runRuleForAdmission(db, accountId, userId, {
    ruleKey: 'fee_outstanding',
    admissionId,
    dedupeKey: feeOutstandingDedupeKey(
      accountId,
      admissionId,
      summary.outstanding,
    ),
    title: 'Fee payment reminder',
    description: `An outstanding balance remains after recent payment activity.`,
    context: {
      outstanding: summary.outstanding,
      total_fee: summary.total_fee,
      total_paid: summary.total_paid,
      payment_status: summary.payment_status,
    },
  });
  return { admissionId, result };
}

// ------------------------------------------------------------
// C. Admission created — welcome follow-up
// ------------------------------------------------------------

/**
 * Called after the authoritative admission creation service succeeds.
 * Fires at most once per admission — ever — through the welcome dedupe
 * key (account + admission).
 */
export async function evaluateAdmissionCreated(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  admissionId: string,
): Promise<AdmissionEvaluation> {
  if (!(await isRuleEnabled(db, accountId, 'admission_welcome'))) {
    return { admissionId, result: { outcome: 'disabled' } };
  }

  const result = await runRuleForAdmission(db, accountId, userId, {
    ruleKey: 'admission_welcome',
    admissionId,
    dedupeKey: welcomeDedupeKey(accountId, admissionId),
    title: 'New admission welcome',
    description:
      'Welcome the new student and share batch timings and onboarding details.',
    context: { event: 'admission_created' },
  });
  return { admissionId, result };
}

// ------------------------------------------------------------
// D. Exam results saved — per-student notification
// ------------------------------------------------------------

export interface ExamResultLike {
  admissionId: string;
  absent: boolean;
}

/**
 * Called after saveExamResults() succeeds. Only students with actual
 * scored results are followed up — absent students have no result to
 * notify and their absence belongs to the attendance flow. Re-saving
 * the same exam's marks stays silent via the exam-event dedupe key.
 */
export async function evaluateExamResultsSaved(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  params: {
    examEventId: string;
    results: readonly ExamResultLike[];
  },
): Promise<AdmissionEvaluation[]> {
  // Collapse duplicate rows for the same student within one save so a
  // single event can never produce double work downstream.
  const scoredStudents = [
    ...new Set(
      (params.results ?? [])
        .filter((row) => row && !row.absent && !!row.admissionId)
        .map((row) => row.admissionId),
    ),
  ];
  if (scoredStudents.length === 0) return [];

  if (!(await isRuleEnabled(db, accountId, 'exam_result'))) {
    return scoredStudents.map((admissionId) => ({
      admissionId,
      result: { outcome: 'disabled' as const },
    }));
  }

  const evaluations: AdmissionEvaluation[] = [];
  for (const admissionId of scoredStudents) {
    const result = await runRuleForAdmission(db, accountId, userId, {
      ruleKey: 'exam_result',
      admissionId,
      dedupeKey: examResultDedupeKey(accountId, admissionId, params.examEventId),
      title: 'Exam result published',
      description: 'Results were saved for a recent exam.',
      context: { exam_event_id: params.examEventId },
    });
    evaluations.push({ admissionId, result });
  }
  return evaluations;
}
