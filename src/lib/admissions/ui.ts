// ============================================================
// Admissions UI helpers — pure, unit-testable, no I/O.
//
// Client-side helpers for the Phase 3 admissions operations UI
// (src/app/(dashboard)/admissions + src/components/admissions).
// Everything security-relevant stays server-side; these helpers
// only shape/filter data the admissions API already scoped to the
// authenticated account.
//
// Same convention as src/lib/admissions/validation.ts: functions
// are total, never throw on bad input, and return explicit
// error strings so forms can render them inline.
// ============================================================

import { remainingBalance } from './validation'

// ------------------------------------------------------------
// Dates
// ------------------------------------------------------------

/**
 * Format an admission/payment date for display.
 *
 * Date-only values ('YYYY-MM-DD', how Postgres DATE columns come
 * back) are formatted from their parts — parsing them with
 * `new Date()` would read them as UTC midnight and shift the day
 * for users west of UTC. Full timestamps keep the normal parse.
 * Returns '—' for empty/invalid input so table cells stay honest
 * without null-checks at every call site.
 */
export function formatAdmissionDate(value?: string | null): string {
  if (!value) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return Number.isNaN(date.getTime())
      ? '—'
      : date.toLocaleDateString(undefined, {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        });
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? '—'
    : parsed.toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
}

/** Today as a YYYY-MM-DD string in the user's local timezone —
 *  the default value for the payment-date input. toLocaleDateString
 *  with the 'en-CA' locale yields ISO order without UTC shifting. */
export function todayLocalIsoDate(): string {
  return new Date().toLocaleDateString('en-CA');
}

// ------------------------------------------------------------
// Search
// ------------------------------------------------------------

interface SearchableAdmission {
  contact?: { name?: string | null; phone?: string | null } | null;
}

/**
 * Case-insensitive search over the student/contact name and phone.
 * Queries containing ≥3 digits also match digit-normalised phone
 * numbers, so "+91 98765…" finds "9876543210" and vice versa.
 * An empty query matches everything.
 */
export function matchesAdmissionSearch(
  admission: SearchableAdmission,
  rawQuery: string,
): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;

  const name = (admission.contact?.name ?? '').toLowerCase();
  const digitsOnly = (admission.contact?.phone ?? '').replace(/\D+/g, '');
  const queryDigits = query.replace(/\D+/g, '');

  if (queryDigits.length >= 3 && digitsOnly.includes(queryDigits)) {
    return true;
  }
  return name.includes(query);
}

// ------------------------------------------------------------
// Payment math
// ------------------------------------------------------------

/** Rounds to 2 decimals so float drift can never fake an
 *  overpayment by 1e-10 rupees. */
function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface PaymentTotalsOk {
  ok: true;
  /** Cumulative amount paid after recording this payment — this is
   *  what POST /api/admissions/[id]/payment expects as amount_paid. */
  newTotalPaid: number;
  /** Remaining balance after this payment (never negative). */
  balanceAfter: number;
}

export interface PaymentTotalsError {
  ok: false;
  /** Human-readable message for inline rendering next to the field. */
  error: string;
}

/**
 * Validate a manually-entered payment against an admission's fee
 * state BEFORE submission:
 *
 *   - amount must parse to a number > 0,
 *   - current paid + amount must not exceed total_fee (overpayment
 *     guard; the server re-validates — this just prevents the
 *     guaranteed-failure request),
 *   - results are rounded to whole minor-unit precision.
 */
export function computePaymentTotals(
  totalFee: number,
  currentPaid: number,
  enteredAmount: unknown,
): PaymentTotalsOk | PaymentTotalsError {
  const fee = roundMoney(Number(totalFee) || 0);
  const paid = roundMoney(Number(currentPaid) || 0);

  const trimmed =
    typeof enteredAmount === 'number'
      ? String(enteredAmount)
      : String(enteredAmount ?? '').trim();
  if (trimmed === '') {
    return { ok: false, error: 'Enter the payment amount' };
  }
  const amount = Number(trimmed);
  if (!Number.isFinite(amount)) {
    return { ok: false, error: 'Payment amount must be a number' };
  }
  if (amount <= 0) {
    return { ok: false, error: 'Payment amount must be greater than zero' };
  }

  const newTotalPaid = roundMoney(paid + amount);
  if (newTotalPaid > fee) {
    return {
      ok: false,
      error: `Payment exceeds the remaining balance`,
    };
  }
  return { ok: true, newTotalPaid, balanceAfter: remainingBalance(fee, newTotalPaid) };
}
