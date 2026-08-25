// ============================================================
// Fees & payments service — server-side student fee ledger on top
// of the migration 044 schema (payments + record_student_payment).
//
// Mirrors the architecture of src/lib/attendance/service.ts:
//
//   - every operation takes an accountId derived from the
//     authenticated server context (never client-supplied),
//   - the admission is verified to belong to the account before any
//     read or write — a foreign or unknown admission is a 404 that
//     leaks nothing about the other organisation,
//   - the authoritative financial totals live here: the UI renders
//     what this service returns and never re-derives money math,
//   - recordPayment() delegates the ledger insert + admissions
//     aggregate refresh to the record_student_payment RPC so the two
//     writes are atomic and race-free at the database level.
//
// Money convention: NUMERIC(12,2) in Postgres; Supabase hands NUMERIC
// back as a string, so this module normalises to JS numbers via
// toNumber() (safe here — 2-decimal values round-trip exactly through
// IEEE doubles) and never lets raw strings reach the UI.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import {
  validateAdmissionId,
  validateRecordPaymentInput,
  type PaymentMethod,
  type RecordPaymentInput,
} from './validation'

// Re-export so API routes can import the input type from the service
// layer (same convention as the admissions/attendance services).
export type { PaymentMethod, RecordPaymentInput } from './validation'

// ------------------------------------------------------------
// Errors — same convention as attendance/admissions services.
// FeesConflictError covers state clashes that are valid requests in
// isolation but collide with current data (overpayment, cancelled
// admission) → HTTP 409.
// ------------------------------------------------------------

export class FeesValidationError extends Error {
  readonly status = 400 as const
  constructor(message: string) {
    super(message)
    this.name = 'FeesValidationError'
  }
}

export class FeesNotFoundError extends Error {
  readonly status = 404 as const
  constructor(message: string) {
    super(message)
    this.name = 'FeesNotFoundError'
  }
}

export class FeesConflictError extends Error {
  readonly status = 409 as const
  constructor(message: string) {
    super(message)
    this.name = 'FeesConflictError'
  }
}

/** Generic DB failure — never leaks driver details to clients. */
function throwDbError(what: string): never {
  throw new Error(`Failed to ${what}`)
}

/**
 * Supabase returns NUMERIC columns as strings. Money here is always
 * 2-decimal NUMERIC, which round-trips exactly through a JS double,
 * so Number() is lossless for every value the schema can store.
 */
export function toNumber(value: unknown): number {
  const n = Number(value ?? 0)
  return Number.isFinite(n) ? n : 0
}

// ------------------------------------------------------------
// Row / summary shapes
// ------------------------------------------------------------

/** One payments ledger row as returned by listStudentPayments(). */
export interface PaymentRow {
  id: string
  account_id: string
  admission_id: string
  amount: number
  payment_date: string
  payment_method: PaymentMethod
  reference_number: string | null
  notes: string | null
  created_at: string
}

/**
 * Authoritative fee state for one student. `total_paid` comes from the
 * admission's DB-maintained aggregate (kept in sync atomically by
 * record_student_payment), never from client-side math.
 */
export interface StudentFeeSummary {
  admission_id: string
  student_name: string | null
  course_name: string | null
  batch_name: string | null
  total_fee: number
  total_paid: number
  outstanding: number
  payment_count: number
  payment_status: 'pending' | 'partial' | 'paid'
  admission_status: 'admitted' | 'cancelled'
}

/** Admission identity + fee columns, verified to belong to the account. */
interface AdmissionFeeRow {
  id: string
  status: string
  total_fee: unknown
  amount_paid: unknown
  payment_status: string
  contact?: { name?: string | null } | null
  course?: { name?: string | null } | null
  batch?: { name?: string | null } | null
}

const SUMMARY_SELECT =
  'id, status, total_fee, amount_paid, payment_status, ' +
  'contact:contacts(id, name), course:courses(id, name), batch:batches(id, name)'

/**
 * Load one account-scoped admission with its fee columns, or throw
 * FeesNotFoundError (404) when it does not exist in this account.
 * Every public operation funnels through here so ownership is
 * enforced exactly once per code path.
 */
async function getAdmissionFeeRowOrThrow(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
): Promise<AdmissionFeeRow> {
  const { data, error } = await db
    .from('admissions')
    .select(SUMMARY_SELECT)
    .eq('account_id', accountId)
    .eq('id', admissionId)
    .maybeSingle()
  if (error) throwDbError('query admissions')
  if (!data) throw new FeesNotFoundError('Admission not found')
  // Same untyped-row conversion the admissions service uses.
  return data as unknown as AdmissionFeeRow
}

function buildSummary(
  admission: AdmissionFeeRow,
  paymentCount: number,
): StudentFeeSummary {
  const totalFee = toNumber(admission.total_fee)
  const totalPaid = toNumber(admission.amount_paid)
  return {
    admission_id: admission.id,
    student_name: admission.contact?.name ?? null,
    course_name: admission.course?.name ?? null,
    batch_name: admission.batch?.name ?? null,
    total_fee: totalFee,
    total_paid: totalPaid,
    // Never negative — a defensive clamp that keeps the UI honest
    // even if legacy rows ever drift against the CHECK constraints.
    outstanding: Math.max(totalFee - totalPaid, 0),
    payment_count: paymentCount,
    payment_status:
      admission.payment_status === 'paid' ||
      admission.payment_status === 'partial'
        ? admission.payment_status
        : 'pending',
    admission_status: admission.status === 'cancelled' ? 'cancelled' : 'admitted',
  }
}

/**
 * Authoritative fee summary for one student: totals, paid amount and
 * outstanding balance straight from the account-scoped admission row,
 * plus how many ledger receipts exist.
 */
export async function getStudentFeeSummary(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
): Promise<StudentFeeSummary> {
  const idError = validateAdmissionId(admissionId)
  if (idError) throw new FeesValidationError(idError)

  const admission = await getAdmissionFeeRowOrThrow(db, accountId, admissionId)

  const { count, error } = await db
    .from('payments')
    .select('id', { count: 'exact', head: true })
    .eq('account_id', accountId)
    .eq('admission_id', admissionId)
  if (error) throwDbError('count payments')

  return buildSummary(admission, count ?? 0)
}

/**
 * Newest-first payment history for one student. Rows are double-
 * scoped (account_id + admission_id) so even a hypothetical RLS gap
 * could not mix organisations.
 */
export async function listStudentPayments(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
): Promise<PaymentRow[]> {
  const idError = validateAdmissionId(admissionId)
  if (idError) throw new FeesValidationError(idError)

  // Ownership check first — unknown/foreign admissions are a plain 404.
  await getAdmissionFeeRowOrThrow(db, accountId, admissionId)

  const { data, error } = await db
    .from('payments')
    .select(
      'id, account_id, admission_id, amount, payment_date, ' +
        'payment_method, reference_number, notes, created_at',
    )
    .eq('account_id', accountId)
    .eq('admission_id', admissionId)
    .order('payment_date', { ascending: false })
    .order('created_at', { ascending: false })
  if (error) throwDbError('query payments')

  const rows = (data ?? []) as unknown as Array<Record<string, unknown>>
  return rows.map((row) => ({
    id: String(row['id']),
    account_id: String(row['account_id']),
    admission_id: String(row['admission_id']),
    amount: toNumber(row['amount']),
    payment_date: String(row['payment_date']),
    payment_method: row['payment_method'] as PaymentMethod,
    reference_number:
      row['reference_number'] == null ? null : String(row['reference_number']),
    notes: row['notes'] == null ? null : String(row['notes']),
    created_at: String(row['created_at']),
  }))
}

// ------------------------------------------------------------
// Recording payments
// ------------------------------------------------------------

/**
 * Map a record_student_payment failure onto the service's typed
 * errors. The RPC raises bare message codes (see migration 044);
 * anything unexpected collapses to a generic infrastructure error so
 * internals never reach the wire.
 */
function mapRpcError(error: { message?: string } | null): never {
  const message = error?.message ?? ''
  if (message === 'ADMISSION_NOT_FOUND') {
    throw new FeesNotFoundError('Admission not found')
  }
  if (message === 'ADMISSION_CANCELLED') {
    throw new FeesConflictError(
      'Payments cannot be recorded against a cancelled admission',
    )
  }
  if (message === 'OVERPAYMENT') {
    throw new FeesConflictError(
      'Payment exceeds the outstanding balance',
    )
  }
  if (message === 'INVALID_AMOUNT') {
    throw new FeesValidationError('amount must be greater than zero')
  }
  if (message === 'INVALID_PAYMENT_METHOD') {
    throw new FeesValidationError(
      'payment method must be one of: cash, upi, bank_transfer, card, other',
    )
  }
  console.error('[fees/service] record_student_payment failed:', error)
  throw new Error('Failed to record the payment')
}

export interface RecordedPaymentResult {
  /** The ledger row just created (already normalised). */
  payment: PaymentRow
  /** Fresh authoritative summary AFTER the payment was recorded. */
  summary: StudentFeeSummary
}

/**
 * Record one payment against a student's admission.
 *
 * Flow: validate payload → hand everything to the atomic
 * record_student_payment RPC (which re-checks ownership under RLS,
 * locks the admission row, rejects overpayment/cancelled admissions,
 * inserts the ledger row and refreshes the aggregate in one
 * transaction) → re-read the summary so callers get authoritative
 * totals without doing money math themselves.
 *
 * There is deliberately NO delete/edit/refund operation here — the
 * MVP is an append-only receipt ledger.
 */
export async function recordPayment(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
  input: RecordPaymentInput,
): Promise<RecordedPaymentResult> {
  const idError = validateAdmissionId(admissionId)
  if (idError) throw new FeesValidationError(idError)

  const inputError = validateRecordPaymentInput(input)
  if (inputError) throw new FeesValidationError(inputError)

  // Normalise before the RPC: amount as a clean JS number, optional
  // text trimmed-or-null so the DB stores canonical values.
  const amount = Number(String(input.amount).trim())
  const reference =
    input.reference_number == null || input.reference_number === ''
      ? null
      : String(input.reference_number).trim()
  const notes =
    input.notes == null || input.notes === ''
      ? null
      : String(input.notes).trim()

  const { data, error } = await db.rpc('record_student_payment', {
    p_account_id: accountId,
    p_admission_id: admissionId,
    p_amount: amount,
    p_payment_method: input.payment_method,
    p_payment_date: String(input.payment_date),
    p_reference_number: reference,
    p_notes: notes,
  })
  if (error) mapRpcError(error)

  const raw = (data ?? {}) as Record<string, unknown>
  const payment: PaymentRow = {
    id: String(raw['id'] ?? ''),
    account_id: String(raw['account_id'] ?? accountId),
    admission_id: String(raw['admission_id'] ?? admissionId),
    amount: toNumber(raw['amount'] ?? amount),
    payment_date: String(raw['payment_date'] ?? input.payment_date),
    payment_method: raw['payment_method'] as PaymentMethod,
    reference_number:
      raw['reference_number'] == null
        ? null
        : String(raw['reference_number']),
    notes: raw['notes'] == null ? null : String(raw['notes']),
    created_at: String(raw['created_at'] ?? ''),
  }

  // Authoritative post-write state straight from the database.
  const summary = await getStudentFeeSummary(db, accountId, admissionId)
  return { payment, summary }
}