// ============================================================
// Fees & payments validation — pure, unit-testable, no I/O.
//
// Validates the payment ledger on top of the schema created by
// migration 044_payments.sql (payments table + record_student_payment
// RPC) against the admissions fee columns from migration 042.
//
// Money rules (mirroring the DB CHECKs, which remain the final
// boundary):
//   - amount > 0 (zero and negative are rejected)
//   - amount fits NUMERIC(12,2): finite, at most two decimal places
//   - admission's paid-so-far + amount <= total_fee (overpayment is
//     a conflict, not a validation error — see FeesConflictError)
//   - payment_date is a strict ISO YYYY-MM-DD calendar date
//   - payment_method ∈ cash | upi | bank_transfer | card | other
//
// Every validator returns `null` when the value is valid, or a
// human-readable error string — same convention as
// src/lib/attendance/validation.ts. They reuse the UUID helper from
// src/lib/deals/validation.
// ============================================================

import { isValidUuid } from '../deals/validation'

// ------------------------------------------------------------
// Domains — mirror migration 044 CHECK constraints exactly.
// ------------------------------------------------------------

export const PAYMENT_METHODS = [
  'cash',
  'upi',
  'bank_transfer',
  'card',
  'other',
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Read-only list of accepted method strings, for tests and UIs. */
export const PAYMENT_METHODS_LIST: readonly PaymentMethod[] = PAYMENT_METHODS;

export function isPaymentMethod(value: unknown): value is PaymentMethod {
  return (
    typeof value === 'string' &&
    (PAYMENT_METHODS_LIST as readonly string[]).includes(value)
  );
}

// ------------------------------------------------------------
// Field limits — mirror migration 044 CHECK constraints.
// ------------------------------------------------------------

export const REFERENCE_NUMBER_MAX = 200;
export const NOTES_MAX = 5000;

/**
 * Upper bound implied by NUMERIC(12,2). Anything above it can never
 * be stored, so rejecting early keeps DB errors out of the happy path.
 */
export const AMOUNT_MAX = 9_999_999_999.99;

/**
 * Validate an admission ID. Returns `null` when the value is a valid
 * UUID, otherwise a short error message.
 */
export function validateAdmissionId(value: unknown): string | null {
  if (!isValidUuid(value)) return 'admission ID is required';
  return null;
}

/**
 * Validate a payment amount.
 *
 * Rules:
 *   - must be a finite number (strings that parse cleanly are
 *     accepted — HTML inputs hand us strings),
 *   - strictly greater than zero,
 *   - no more than two decimal places (NUMERIC(12,2); silently
 *     rounding money would hide real drift),
 *   - within the NUMERIC(12,2) range.
 */
export function validateAmount(value: unknown): string | null {
  if (value === undefined || value === null || value === '') {
    return 'amount is required';
  }
  const amount =
    typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(amount)) {
    return 'amount must be a number';
  }
  if (amount <= 0) {
    return 'amount must be greater than zero';
  }
  if (Math.round(amount * 100) !== Number((amount * 100).toFixed(6))) {
    return 'amount can have at most two decimal places';
  }
  if (amount > AMOUNT_MAX) {
    return 'amount is too large';
  }
  return null;
}

/**
 * Validate an ISO YYYY-MM-DD payment date.
 *
 * Same contract as validateAttendanceDate: plain strings only, the
 * components are re-checked against Date so impossible dates such as
 * `2026-02-30` are rejected.
 */
export function validatePaymentDate(
  value: unknown,
  required = true,
): string | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) {
    return required ? 'payment date is required' : null;
  }
  if (typeof value !== 'string') {
    return 'payment date must be a string';
  }
  const dateStr = value;
  const isoRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!isoRegex.test(dateStr)) {
    return 'payment date must be YYYY-MM-DD';
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  // Use UTC to avoid timezone drift, ensuring that the parsed date
  // truly matches the provided calendar components.
  const utcDate = new Date(Date.UTC(y, m - 1, d));
  if (
    utcDate.getUTCFullYear() !== y ||
    utcDate.getUTCMonth() + 1 !== m ||
    utcDate.getUTCDate() !== d
  ) {
    return 'payment date must be a valid date';
  }
  return null;
}

/**
 * Validate a payment method. Strict on purpose — the five values map
 * one-to-one onto the payments_method_check constraint.
 */
export function validatePaymentMethod(value: unknown): string | null {
  if (value == null) return 'payment method is required';
  if (!isPaymentMethod(value)) {
    return `payment method must be one of: ${PAYMENT_METHODS_LIST.join(', ')}`;
  }
  return null;
}

/** Optional reference number — mirrors payments_reference_length. */
export function validateReferenceNumber(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') return 'reference number must be text';
  if (value.trim().length > REFERENCE_NUMBER_MAX) {
    return `reference number must be ${REFERENCE_NUMBER_MAX} characters or fewer`;
  }
  return null;
}

/** Optional free-form notes — mirrors payments_notes_length. */
export function validateNotes(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') return 'notes must be text';
  if (value.trim().length > NOTES_MAX) {
    return `notes must be ${NOTES_MAX} characters or fewer`;
  }
  return null;
}

// ------------------------------------------------------------
// Composite input
// ------------------------------------------------------------

/** Payload accepted by POST /api/students/[admissionId]/payments. */
export interface RecordPaymentInput {
  amount: number | string;
  payment_date?: unknown;
  payment_method?: unknown;
  reference_number?: unknown;
  notes?: unknown;
}

/**
 * Validate everything needed to record one payment EXCEPT the
 * overpayment rule, which needs the admission's current state and is
 * therefore a service-layer concern (FeesConflictError → HTTP 409).
 *
 * Returns `null` when the payload is well-formed, otherwise the first
 * human-readable error encountered.
 */
export function validateRecordPaymentInput(input: unknown): string | null {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) {
    return 'input is missing';
  }
  const i = input as Record<string, unknown>;
  const amountError = validateAmount(i['amount']);
  if (amountError) return amountError;
  const methodError = validatePaymentMethod(i['payment_method']);
  if (methodError) return methodError;
  const dateError = validatePaymentDate(i['payment_date']);
  if (dateError) return dateError;
  const referenceError = validateReferenceNumber(i['reference_number']);
  if (referenceError) return referenceError;
  const notesError = validateNotes(i['notes']);
  if (notesError) return notesError;
  return null;
}