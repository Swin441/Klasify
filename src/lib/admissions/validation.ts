// ============================================================
// Admissions validation — pure, unit-testable, no I/O.
//
// Validates the admission lifecycle on top of the schema created
// by migration 042_coaching_admissions.sql:
//
//   admissions        — total_fee / amount_paid / payment_status /
//                       payment_date / payment_reference / status /
//                       admission_date / notes / counsellor
//   student_profiles  — guardian_name / guardian_phone / education /
//                       graduation_year
//
// Money rules (mirroring the DB CHECKs, which remain the final
// boundary):
//   - total_fee  >= 0 (required)
//   - amount_paid >= 0 and <= total_fee
//   - payment_status ∈ pending | partial | paid and must stay
//     consistent with the amounts:
//       amount_paid === total_fee        → paid
//       amount_paid === 0                → pending
//       otherwise                        → partial
//   - remaining_balance = total_fee - amount_paid (never negative)
//
// Status transitions: admitted → cancelled only (one-way; a
// cancelled admission is an immutable record).
//
// Every validator returns `null` when valid, or a human-readable
// error string — same convention as src/lib/deals/validation.ts.
// ============================================================

import {
  GRADUATION_YEAR_MAX,
  GRADUATION_YEAR_MIN,
  isValidUuid,
} from '../deals/validation'

// ------------------------------------------------------------
// Domains — mirror migration 042 CHECK constraints exactly.
// ------------------------------------------------------------

export const PAYMENT_STATUSES = ['pending', 'partial', 'paid'] as const;
export type PaymentStatusValue = (typeof PAYMENT_STATUSES)[number];

export const ADMISSION_STATUSES = ['admitted', 'cancelled'] as const;
export type AdmissionStatusValue = (typeof ADMISSION_STATUSES)[number];

export function isPaymentStatus(value: unknown): value is PaymentStatusValue {
  return (
    typeof value === 'string' &&
    (PAYMENT_STATUSES as readonly string[]).includes(value)
  );
}

export function isAdmissionStatus(
  value: unknown,
): value is AdmissionStatusValue {
  return (
    typeof value === 'string' &&
    (ADMISSION_STATUSES as readonly string[]).includes(value)
  );
}

// ------------------------------------------------------------
// Text bounds — mirror migration 042 CHECK constraints.
// ------------------------------------------------------------

const NOTES_MAX = 5000;
const PAYMENT_REFERENCE_MAX = 200;
const GUARDIAN_NAME_MAX = 200;
const GUARDIAN_PHONE_MAX = 50;
const EDUCATION_MAX = 200;

function validateOptionalText(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') return `${field} must be text`;
  if (value.trim().length > maxLength) {
    return `${field} must be ${maxLength} characters or fewer`;
  }
  return null;
}

function validateOptionalUuid(value: unknown, field: string): string | null {
  if (value == null || value === '') return null;
  if (!isValidUuid(value)) return `${field} must be a valid UUID`;
  return null;
}

function validateRequiredUuid(value: unknown, field: string): string | null {
  if (!isValidUuid(value)) return `${field} is required`;
  return null;
}

function validateDate(value: unknown, field: string, required: boolean): string | null {
  if (value == null || value === '') {
    return required ? `${field} is required` : null;
  }
  if (typeof value !== 'string') return `${field} must be a date`;
  if (Number.isNaN(new Date(value).getTime())) {
    return `${field} must be a valid date`;
  }
  return null;
}

// ------------------------------------------------------------
// Money
// ------------------------------------------------------------

export function validateTotalFee(value: unknown): string | null {
  if (value == null || value === '') return 'total_fee is required';
  const fee = Number(value);
  if (typeof value !== 'number' || Number.isNaN(fee)) {
    return 'total_fee must be a number';
  }
  if (fee < 0) return 'total_fee must be zero or greater';
  return null;
}

export function validateAmountPaid(value: unknown): string | null {
  if (value == null || value === '') return null; // optional, defaults to 0
  const amount = Number(value);
  if (typeof value !== 'number' || Number.isNaN(amount)) {
    return 'amount_paid must be a number';
  }
  if (amount < 0) return 'amount_paid must be zero or greater';
  return null;
}

/**
 * Derived payment status for a fee/amount pair. The UI uses this to
 * keep the status badge honest; the service uses it to reject
 * inconsistent explicit statuses.
 */
export function derivePaymentStatus(
  totalFee: number,
  amountPaid: number,
): PaymentStatusValue {
  if (amountPaid === totalFee) return 'paid';
  if (amountPaid === 0) return 'pending';
  return 'partial';
}

/**
 * remaining_balance = total_fee - amount_paid, clamped at zero so a
 * stale over-payment can never render a negative balance.
 */
export function remainingBalance(totalFee: number, amountPaid: number): number {
  return Math.max(0, totalFee - amountPaid);
}

/**
 * Validates that an explicit payment status is consistent with the
 * amounts. Returns null when consistent (or when no status given).
 */
export function validatePaymentConsistency(
  totalFee: unknown,
  amountPaid: unknown,
  status: unknown,
): string | null {
  const feeError = validateTotalFee(totalFee);
  if (feeError) return feeError;
  const amountError = validateAmountPaid(amountPaid);
  if (amountError) return amountError;

  const fee = Number(totalFee);
  const paid = amountPaid == null || amountPaid === '' ? 0 : Number(amountPaid);
  if (paid > fee) return 'amount_paid cannot exceed total_fee';

  if (status == null || status === '') return null;
  if (!isPaymentStatus(status)) {
    return 'payment_status must be pending, partial, or paid';
  }
  const derived = derivePaymentStatus(fee, paid);
  if (status !== derived) {
    return `payment_status '${status}' is inconsistent with the amounts — expected '${derived}'`;
  }
  return null;
}

// ------------------------------------------------------------
// Individual field validators
// ------------------------------------------------------------

export function validateAdmissionDate(value: unknown): string | null {
  return validateDate(value, 'admission_date', true);
}

export function validatePaymentDate(value: unknown): string | null {
  return validateDate(value, 'payment_date', false);
}

export function validatePaymentReference(value: unknown): string | null {
  return validateOptionalText(value, 'payment_reference', PAYMENT_REFERENCE_MAX);
}

export function validateAdmissionNotes(value: unknown): string | null {
  return validateOptionalText(value, 'notes', NOTES_MAX);
}

export function validateCounsellorId(value: unknown): string | null {
  return validateOptionalUuid(value, 'counsellor_id');
}

export function validateGuardianName(value: unknown): string | null {
  return validateOptionalText(value, 'guardian_name', GUARDIAN_NAME_MAX);
}

export function validateGuardianPhone(value: unknown): string | null {
  return validateOptionalText(value, 'guardian_phone', GUARDIAN_PHONE_MAX);
}

export function validateProfileEducation(value: unknown): string | null {
  return validateOptionalText(value, 'education', EDUCATION_MAX);
}

export function validateProfileGraduationYear(value: unknown): string | null {
  if (value == null || value === '') return null;
  const year = Number(value);
  if (typeof value !== 'number' || Number.isNaN(year)) {
    return 'graduation_year must be a number';
  }
  if (!Number.isInteger(year)) {
    return 'graduation_year must be a whole number';
  }
  if (year < GRADUATION_YEAR_MIN || year > GRADUATION_YEAR_MAX) {
    return `graduation_year must be between ${GRADUATION_YEAR_MIN} and ${GRADUATION_YEAR_MAX}`;
  }
  return null;
}

// ------------------------------------------------------------
// Status transitions
// ------------------------------------------------------------

/**
 * Only admitted → cancelled is allowed. A cancelled admission is an
 * immutable record; it can never be reopened or edited.
 */
export function validateAdmissionTransition(
  current: unknown,
  next: unknown,
): string | null {
  if (!isAdmissionStatus(current)) return 'current admission status is invalid';
  if (next === undefined || next === null) return null;
  if (!isAdmissionStatus(next)) {
    return 'status must be admitted or cancelled';
  }
  if (current === 'cancelled') {
    return 'A cancelled admission cannot be changed';
  }
  if (next !== 'cancelled') {
    return 'Only cancelling an admission is supported';
  }
  return null;
}

// ------------------------------------------------------------
// Input shapes + composite validation
// ------------------------------------------------------------

export interface AdmissionCreateInput {
  deal_id?: unknown;
  course_id?: unknown;
  batch_id?: unknown;
  admission_date?: unknown;
  total_fee?: unknown;
  amount_paid?: unknown;
  payment_status?: unknown;
  payment_date?: unknown;
  payment_reference?: unknown;
  counsellor_id?: unknown;
  notes?: unknown;
}

export interface AdmissionUpdateInput {
  course_id?: unknown;
  batch_id?: unknown;
  admission_date?: unknown;
  total_fee?: unknown;
  amount_paid?: unknown;
  payment_status?: unknown;
  payment_date?: unknown;
  payment_reference?: unknown;
  counsellor_id?: unknown;
  notes?: unknown;
  status?: unknown;
}

export interface StudentProfileInput {
  guardian_name?: unknown;
  guardian_phone?: unknown;
  education?: unknown;
  graduation_year?: unknown;
}

export interface PaymentInput {
  amount_paid?: unknown;
  payment_status?: unknown;
  payment_date?: unknown;
  payment_reference?: unknown;
}

/** Composite validation for creating an admission from a deal. */
export function validateAdmissionCreate(input: AdmissionCreateInput): string | null {
  const dealError = validateRequiredUuid(input.deal_id, 'deal_id');
  if (dealError) return dealError;
  const courseError = validateOptionalUuid(input.course_id, 'course_id');
  if (courseError) return courseError;
  const batchError = validateOptionalUuid(input.batch_id, 'batch_id');
  if (batchError) return batchError;
  const dateError = validateAdmissionDate(input.admission_date);
  if (dateError) return dateError;
  const feeError = validateTotalFee(input.total_fee);
  if (feeError) return feeError;
  const amountError = validateAmountPaid(input.amount_paid);
  if (amountError) return amountError;
  const consistencyError = validatePaymentConsistency(
    input.total_fee,
    input.amount_paid,
    input.payment_status,
  );
  if (consistencyError) return consistencyError;
  const paymentDateError = validatePaymentDate(input.payment_date);
  if (paymentDateError) return paymentDateError;
  const referenceError = validatePaymentReference(input.payment_reference);
  if (referenceError) return referenceError;
  const counsellorError = validateCounsellorId(input.counsellor_id);
  if (counsellorError) return counsellorError;
  const notesError = validateAdmissionNotes(input.notes);
  if (notesError) return notesError;
  return null;
}

/**
 * Composite validation for updating an admission. `current` carries
 * the persisted row so omitted fields keep their values and the
 * payment consistency check sees the merged amounts.
 */
export function validateAdmissionUpdate(
  input: AdmissionUpdateInput,
  current: {
    course_id: string | null;
    batch_id: string | null;
    admission_date: string;
    total_fee: number;
    amount_paid: number;
    payment_status: PaymentStatusValue;
    payment_date: string | null;
    payment_reference: string | null;
    counsellor_id: string | null;
    notes: string | null;
    status: AdmissionStatusValue;
  },
): string | null {
  const transitionError = validateAdmissionTransition(
    current.status,
    input.status,
  );
  if (transitionError) return transitionError;

  const courseError = validateOptionalUuid(input.course_id, 'course_id');
  if (courseError) return courseError;
  const batchError = validateOptionalUuid(input.batch_id, 'batch_id');
  if (batchError) return batchError;

  const merged = {
    admission_date: input.admission_date ?? current.admission_date,
    total_fee: input.total_fee === undefined ? current.total_fee : input.total_fee,
    amount_paid:
      input.amount_paid === undefined ? current.amount_paid : input.amount_paid,
    payment_status:
      input.payment_status === undefined
        ? current.payment_status
        : input.payment_status,
  };
  const dateError = validateAdmissionDate(merged.admission_date);
  if (dateError) return dateError;
  const consistencyError = validatePaymentConsistency(
    merged.total_fee,
    merged.amount_paid,
    merged.payment_status,
  );
  if (consistencyError) return consistencyError;

  const paymentDateError = validatePaymentDate(
    input.payment_date === undefined ? current.payment_date : input.payment_date,
  );
  if (paymentDateError) return paymentDateError;
  const referenceError = validatePaymentReference(
    input.payment_reference === undefined
      ? current.payment_reference
      : input.payment_reference,
  );
  if (referenceError) return referenceError;
  const counsellorError = validateCounsellorId(
    input.counsellor_id === undefined ? current.counsellor_id : input.counsellor_id,
  );
  if (counsellorError) return counsellorError;
  const notesError = validateAdmissionNotes(
    input.notes === undefined ? current.notes : input.notes,
  );
  if (notesError) return notesError;
  return null;
}

/** Composite validation for the payment-recording endpoint. */
export function validatePaymentInput(
  input: PaymentInput,
  current: { total_fee: number; amount_paid: number; status: AdmissionStatusValue },
): string | null {
  if (current.status === 'cancelled') {
    return 'Payments cannot be recorded against a cancelled admission';
  }
  const hasAmount = input.amount_paid !== undefined;
  const hasStatus = input.payment_status !== undefined;
  const hasDate = input.payment_date !== undefined;
  const hasReference = input.payment_reference !== undefined;
  if (!hasAmount && !hasStatus && !hasDate && !hasReference) {
    return 'Nothing to record — provide amount_paid, payment_status, payment_date, or payment_reference';
  }
  const amountError = validateAmountPaid(
    hasAmount ? input.amount_paid : current.amount_paid,
  );
  if (amountError) return amountError;
  const consistencyError = validatePaymentConsistency(
    current.total_fee,
    hasAmount ? input.amount_paid : current.amount_paid,
    hasStatus ? input.payment_status : undefined,
  );
  if (consistencyError) return consistencyError;
  const dateError = validatePaymentDate(
    hasDate ? input.payment_date : undefined,
  );
  if (dateError) return dateError;
  const referenceError = validatePaymentReference(
    hasReference ? input.payment_reference : undefined,
  );
  if (referenceError) return referenceError;
  return null;
}

/** Composite validation for the student profile upsert. */
export function validateStudentProfileInput(
  input: StudentProfileInput,
): string | null {
  const nameError = validateGuardianName(input.guardian_name);
  if (nameError) return nameError;
  const phoneError = validateGuardianPhone(input.guardian_phone);
  if (phoneError) return phoneError;
  const educationError = validateProfileEducation(input.education);
  if (educationError) return educationError;
  const yearError = validateProfileGraduationYear(input.graduation_year);
  if (yearError) return yearError;
  return null;
}