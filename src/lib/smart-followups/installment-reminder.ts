// ============================================================
// Installment reminder — date-state evaluator (Phase 2B Step 2).
//
// The PURE, deterministic evaluation layer that decides whether a
// single installment is currently eligible for the
// `installment_reminder` automation rule.
//
// This module does NOT:
//   - send WhatsApp or create follow-ups,
//   - claim automation_executions or write any database rows,
//   - read automation settings from the database,
//   - know or care whether its caller is a future daily IST cron or a
//     payment-event trigger.
//
// Everything is a pure function of its inputs. The future execution
// layer composes these results onto the existing Smart Follow-ups run
// pipeline, and derives its dedupe key from the deterministic fields
// exposed here (notably the as-of calendar date).
//
// Date arithmetic is date-ONLY: every YYYY-MM-DD string is parsed to
// a UTC midnight, so day differences are exact multiples of
// 86 400 000 ms and can never shift across DST or local-timezone
// boundaries (unlike `new Date('YYYY-MM-DD')`, which is parsed as UTC
// but then read via local getters — a classic off-by-one trap).
//
// The caller supplies an explicit `asOfDate`; the evaluator never
// calls `new Date()` to decide "today". The future daily cron will
// compute the current Asia/Kolkata calendar date and pass it in.
// ============================================================

import { validateThresholdValue } from './validation';

// ------------------------------------------------------------
// Errors
// ------------------------------------------------------------

/** Input-contract violation for the pure evaluator. */
export class InstallmentReminderValidationError extends Error {
  readonly status = 400 as const;
  constructor(message: string) {
    super(message);
    this.name = 'InstallmentReminderValidationError';
  }
}

// ------------------------------------------------------------
// Types
// ------------------------------------------------------------

/** Date state of an unpaid installment, per the Step-2 contract. */
export type InstallmentReminderState = 'due_soon' | 'due_today' | 'overdue';

/** Inputs a caller must supply — nothing is fetched internally. */
export interface InstallmentReminderInput {
  /** Original installment amount (numeric, > 0). */
  amount: number;
  /** Amount currently allocated to this installment (>= 0). */
  amountPaid: number;
  /** Installment due date as YYYY-MM-DD. */
  dueDate: string;
  /** Evaluation calendar date as YYYY-MM-DD (IST "today"). */
  asOfDate: string;
  /** Days-before-due that eligibility begins; whole number 1..99. */
  threshold: number;
}

/** Deterministic evaluation result for ONE installment. */
export interface InstallmentReminderEvaluation {
  /** True when unpaid and inside a reminder window. */
  eligible: boolean;
  /** `due_soon` | `due_today` | `overdue` — null when not eligible. */
  state: InstallmentReminderState | null;
  /** Echoed input due date (YYYY-MM-DD). */
  dueDate: string;
  /** Echoed input as-of date (YYYY-MM-DD). */
  asOfDate: string;
  /** Calendar-day difference dueDate - asOfDate (negative = overdue). */
  daysUntilDue: number;
  /** max(0, -daysUntilDue). */
  daysOverdue: number;
  /** max(0, amount - amountPaid). */
  remainingAmount: number;
}
// ------------------------------------------------------------
// Date-only helpers (exported for direct testing)
// ------------------------------------------------------------

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

function isRealCalendarDate(
  year: number,
  month: number,
  day: number,
  utcMs: number,
): boolean {
  const dt = new Date(utcMs);
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() + 1 === month &&
    dt.getUTCDate() === day
  );
}

/**
 * Parse a YYYY-MM-DD string as a UTC midnight (epoch ms). Throws
 * {@link InstallmentReminderValidationError} on malformed or
 * non-existent calendar dates (e.g. "2026-02-30"). Anchoring at UTC
 * midnight keeps day arithmetic exact in every timezone.
 */
export function parseDateOnlyToUtcMs(dateStr: string): number {
  if (typeof dateStr !== 'string') {
    throw new InstallmentReminderValidationError(
      `date must be a string (received ${typeof dateStr})`,
    );
  }
  const m = DATE_ONLY_RE.exec(dateStr.trim());
  if (!m) {
    throw new InstallmentReminderValidationError(
      `date must be YYYY-MM-DD (received "${dateStr}")`,
    );
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  if (!isRealCalendarDate(year, month, day, utcMs)) {
    throw new InstallmentReminderValidationError(
      `date does not exist on the calendar (received "${dateStr}")`,
    );
  }
  return utcMs;
}
/**
 * Whole-day difference `toDate - fromDate`, computed on UTC-midnight
 * anchors so the result is exact in every timezone and immune to DST.
 * Throws {@link InstallmentReminderValidationError} on malformed input.
 */
export function diffCalendarDays(fromDate: string, toDate: string): number {
  const fromMs = parseDateOnlyToUtcMs(fromDate);
  const toMs = parseDateOnlyToUtcMs(toDate);
  return Math.round((toMs - fromMs) / MS_PER_DAY);
}

// ------------------------------------------------------------
// Dedupe key — same convention as the trigger dedupe builders
// ------------------------------------------------------------

/**
 * Stable `automation_executions` dedupe key for ONE installment
 * reminder on ONE calendar day:
 * `installment_reminder:<account>:<admission>:<installment>:<YYYY-MM-DD>`.
 *
 * The as-of date IS the dedupe window — re-evaluating the same
 * installment on the same IST calendar day can never re-fire, while
 * any later calendar day derives a fresh key (so due-soon → due-today
 * → overdue may each remind on their own day). Mirrors the shape of
 * absenceDedupeKey()/feeOutstandingDedupeKey() in triggers.ts.
 */
export function installmentReminderDedupeKey(
  accountId: string,
  admissionId: string,
  installmentId: string,
  asOfDate: string,
): string {
  return `installment_reminder:${accountId}:${admissionId}:${installmentId}:${asOfDate}`;
}

// ------------------------------------------------------------
// The evaluator — pure, throws on contract violations only
// ------------------------------------------------------------

/** 2-decimal money subtraction clamped at zero (DB stores NUMERIC(12,2)). */
function remainingOf(amount: number, amountPaid: number): number {
  return Math.max(0, Math.round((amount - amountPaid) * 100) / 100);
}

function requireMoneyField(
  value: unknown,
  field: 'amount' | 'amountPaid',
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new InstallmentReminderValidationError(
      `${field} must be a finite number (received ${String(value)})`,
    );
  }
  if (value < 0) {
    throw new InstallmentReminderValidationError(
      `${field} must not be negative (received ${String(value)})`,
    );
  }
  return value;
}

function requireDateString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new InstallmentReminderValidationError(
      `${field} must be a string (received ${
        value === null ? 'null' : typeof value
      })`,
    );
  }
  // Throws on malformed / non-existent calendar dates.
  parseDateOnlyToUtcMs(value);
  return value;
}

/**
 * Decide whether ONE installment is currently eligible for the
 * `installment_reminder` rule, and in which date state.
 *
 * Source-of-truth rules:
 *   - remaining = max(0, amount - amountPaid); remaining <= 0 means
 *     fully allocated/paid and NEVER eligible,
 *   - `due_date` is a calendar DATE — state is derived from whole-day
 *     arithmetic between `dueDate` and `asOfDate` (never timestamps,
 *     never the stored fee_installments.status),
 *   - due today → `due_today`; 1..threshold days out → `due_soon`;
 *     any days past due → `overdue` (no upper bound); otherwise the
 *     installment is outside every window and not eligible.
 *
 * Purity contract: no database, no clock, no side effects — the same
 * input always yields a deep-equal result. Callers (the future daily
 * IST cron or a payment-event hook) supply the calendar date.
 */
export function evaluateInstallmentReminder(
  input: InstallmentReminderInput,
): InstallmentReminderEvaluation {
  if (input == null || typeof input !== 'object') {
    throw new InstallmentReminderValidationError(
      `input must be an object (received ${String(input)})`,
    );
  }

  // Same 1..99 whole-number gate the settings UI enforces for the
  // installment_reminder rule (low_attendance shares this validator).
  const thresholdError = validateThresholdValue(input.threshold);
  if (thresholdError) {
    throw new InstallmentReminderValidationError(thresholdError);
  }
  const threshold = Number(input.threshold);

  const amount = requireMoneyField(input.amount, 'amount');
  const amountPaid = requireMoneyField(input.amountPaid, 'amountPaid');
  const dueDate = requireDateString(input.dueDate, 'dueDate');
  const asOfDate = requireDateString(input.asOfDate, 'asOfDate');

  const remainingAmount = remainingOf(amount, amountPaid);
  // Calendar days from the as-of date UNTIL the due date; negative
  // means the due date is already past.
  const daysUntilDue = diffCalendarDays(asOfDate, dueDate);
  const daysOverdue = Math.max(0, -daysUntilDue);

  const inWindow =
    daysUntilDue < 0 ||
    daysUntilDue === 0 ||
    (daysUntilDue >= 1 && daysUntilDue <= threshold);

  const eligible = remainingAmount > 0 && inWindow;
  const state: InstallmentReminderState | null = !eligible
    ? null
    : daysUntilDue === 0
      ? 'due_today'
      : daysUntilDue < 0
        ? 'overdue'
        : 'due_soon';

  return {
    eligible,
    state,
    dueDate,
    asOfDate,
    daysUntilDue,
    daysOverdue,
    remainingAmount,
  };
}