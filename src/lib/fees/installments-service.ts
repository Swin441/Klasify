// ============================================================
// Fee installments service — server-side installment plan and
// allocation domain on top of the migration 051 schema.
//
// Financial truth model:
//   payments              = canonical ledger of money received
//   payment_allocations   = canonical record of distribution
//   fee_installments.amount_paid = maintained transactional state
//   admissions.amount_paid = maintained aggregate for compatibility
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { getStudentFeeSummary, toNumber, type StudentFeeSummary } from './service';
import {
  validateCreateInstallmentPlanInput,
  validateRecordInstallmentPaymentInput,
} from './installments-validation';

export type {
  AllocationInput,
  CreateInstallmentPlanInput,
  InstallmentInput,
  RecordInstallmentPaymentInput,
} from './installments-validation';

export class InstallmentsValidationError extends Error {
  readonly status = 400 as const;
  constructor(message: string) { super(message); this.name = 'InstallmentsValidationError'; }
}

export class InstallmentsNotFoundError extends Error {
  readonly status = 404 as const;
  constructor(message: string) { super(message); this.name = 'InstallmentsNotFoundError'; }
}

export class InstallmentsConflictError extends Error {
  readonly status = 409 as const;
  constructor(message: string) { super(message); this.name = 'InstallmentsConflictError'; }
}

function throwDbError(what: string): never {
  throw new Error(`Failed to ${what}`);
}

export interface FeeInstallmentRow {
  id: string; account_id: string; admission_id: string;
  installment_number: number; amount: number; due_date: string;
  amount_paid: number; status: 'pending' | 'partial' | 'paid' | 'overdue';
  created_at: string; updated_at: string;
}

export interface PaymentAllocationRow {
  id: string; account_id: string; payment_id: string;
  installment_id: string; amount: number; created_at: string;
}

export interface InstallmentWithRemaining extends FeeInstallmentRow { remaining: number; }

export interface InstallmentPlan {
  admission_id: string; total_fee: number; total_paid: number;
  outstanding: number; payment_status: 'pending' | 'partial' | 'paid';
  installments: InstallmentWithRemaining[]; unallocated_paid: number;
}

export interface AllocationSuggestionItem {
  installment_id: string; installment_number: number; amount: number;
  due_date: string; remaining: number; suggested_amount: number;
}

export interface AllocationSuggestion {
  payment_amount: number; allocations: AllocationSuggestionItem[]; total_allocated: number;
}

export interface InstallmentPaymentResult {
  payment: PaymentAllocationRow; allocations: PaymentAllocationRow[];
  installments: FeeInstallmentRow[]; summary: StudentFeeSummary;
}

function mapRpcError(error: { message: string }): never {
  const m = error.message;
  if (m === 'INVALID_AMOUNT') throw new InstallmentsValidationError('amount must be greater than zero');
  if (m === 'INVALID_PAYMENT_METHOD') throw new InstallmentsValidationError('payment method must be one of: cash, upi, bank_transfer, card, other');
  if (m === 'INVALID_ALLOCATION') throw new InstallmentsValidationError('allocation amount must be greater than zero');
  if (m === 'ADMISSION_NOT_FOUND') throw new InstallmentsNotFoundError('Admission not found');
  if (m === 'ADMISSION_CANCELLED') throw new InstallmentsConflictError('Payments cannot be recorded against a cancelled admission');
  if (m === 'INSTALLMENT_NOT_FOUND') throw new InstallmentsNotFoundError('Installment not found');
  if (m === 'INSTALLMENT_FOREIGN') throw new InstallmentsConflictError('Installment does not belong to this admission');
  if (m === 'ALLOCATION_EXCEEDS_PAYMENT') throw new InstallmentsConflictError('Allocation total does not match payment amount');
  if (m === 'ALLOCATION_EXCEEDS_INSTALLMENT') throw new InstallmentsConflictError('Allocation exceeds the remaining balance of an installment');
  if (m === 'OVERPAYMENT') throw new InstallmentsConflictError('Payment exceeds the outstanding balance');
  console.error('[installments/service] record_installment_payment failed:', error);
  throw new Error('Failed to record the installment payment');
}

export async function getInstallmentPlan(db: SupabaseClient, accountId: string, admissionId: string): Promise<InstallmentPlan> {
  const summary = await getStudentFeeSummary(db, accountId, admissionId);
  const { data, error } = await db.from('fee_installments').select('*').eq('account_id', accountId).eq('admission_id', admissionId).order('installment_number', { ascending: true });
  if (error) throwDbError('fetch the installment plan');
  const rows = (data ?? []) as Record<string, unknown>[];
  const installments: InstallmentWithRemaining[] = rows.map((row) => {
    const amount = toNumber(row['amount']);
    const paid = toNumber(row['amount_paid']);
    return {
      id: String(row['id']), account_id: String(row['account_id']), admission_id: String(row['admission_id']),
      installment_number: Number(row['installment_number']), amount, due_date: String(row['due_date']),
      amount_paid: paid, status: row['status'] as InstallmentWithRemaining['status'],
      created_at: String(row['created_at']), updated_at: String(row['updated_at']), remaining: Math.max(0, amount - paid),
    };
  });
  const totalAllocatedToInstallments = installments.reduce((sum, inst) => sum + inst.amount_paid, 0);
  const unallocatedPaid = Math.max(0, summary.total_paid - totalAllocatedToInstallments);
  return {
    admission_id: admissionId, total_fee: summary.total_fee, total_paid: summary.total_paid,
    outstanding: summary.outstanding, payment_status: summary.payment_status,
    installments, unallocated_paid: unallocatedPaid,
  };
}

export async function createInstallmentPlan(db: SupabaseClient, accountId: string, admissionId: string, input: unknown): Promise<InstallmentPlan> {
  const summary = await getStudentFeeSummary(db, accountId, admissionId);
  const { data: existing, error: existingError } = await db.from('fee_installments').select('id').eq('account_id', accountId).eq('admission_id', admissionId).limit(1);
  if (existingError) throwDbError('check for existing installment plan');
  if (existing && existing.length > 0) throw new InstallmentsConflictError('An installment plan already exists for this admission');
  const validationError = validateCreateInstallmentPlanInput(input, summary.total_fee);
  if (validationError) throw new InstallmentsValidationError(validationError);
  const i = input as Record<string, unknown>;
  const rawInstallments = i['installments'] as Record<string, unknown>[];
  const insertRows = rawInstallments.map((inst) => ({
    account_id: accountId, admission_id: admissionId,
    installment_number: Number(inst['installment_number']), amount: Number(String(inst['amount']).trim()),
    due_date: String(inst['due_date']), amount_paid: 0, status: 'pending' as const,
  }));
  const { data, error } = await db.from('fee_installments').insert(insertRows).select('*');
  if (error) throwDbError('create the installment plan');
  return getInstallmentPlan(db, accountId, admissionId);
}

export async function suggestInstallmentAllocation(db: SupabaseClient, accountId: string, admissionId: string, paymentAmount: number): Promise<AllocationSuggestion> {
  if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) throw new InstallmentsValidationError('payment amount must be greater than zero');
  const { data, error } = await db.from('fee_installments').select('*').eq('account_id', accountId).eq('admission_id', admissionId).order('due_date', { ascending: true });
  if (error) throwDbError('fetch installments for allocation suggestion');
  const rows = (data ?? []) as Record<string, unknown>[];
  const unpaidInstallments = rows
    .filter((row) => { const s = row['status'] as string; return s === 'pending' || s === 'partial'; })
    .map((row) => ({ id: String(row['id']), installment_number: Number(row['installment_number']), amount: toNumber(row['amount']), due_date: String(row['due_date']), amount_paid: toNumber(row['amount_paid']), remaining: Math.max(0, toNumber(row['amount']) - toNumber(row['amount_paid'])) }))
    .sort((a, b) => { if (a.due_date !== b.due_date) return a.due_date < b.due_date ? -1 : 1; return a.installment_number - b.installment_number; });
  let remainingPayment = paymentAmount;
  const allocations: AllocationSuggestionItem[] = [];
  for (const inst of unpaidInstallments) {
    if (remainingPayment <= 0) break;
    const allocate = Math.min(inst.remaining, remainingPayment);
    if (allocate > 0) {
      allocations.push({ installment_id: inst.id, installment_number: inst.installment_number, amount: inst.amount, due_date: inst.due_date, remaining: inst.remaining, suggested_amount: allocate });
      remainingPayment -= allocate;
    }
  }
  const totalAllocated = allocations.reduce((sum, a) => sum + a.suggested_amount, 0);
  return { payment_amount: paymentAmount, allocations, total_allocated: totalAllocated };
}

export async function recordInstallmentPayment(db: SupabaseClient, accountId: string, admissionId: string, input: unknown): Promise<InstallmentPaymentResult> {
  if (!admissionId || typeof admissionId !== 'string') throw new InstallmentsValidationError('admission ID is required');
  const validationError = validateRecordInstallmentPaymentInput(input);
  if (validationError) throw new InstallmentsValidationError(validationError);
  const i = input as Record<string, unknown>;
  const amount = Number(String(i['amount']).trim());
  const reference = i['reference_number'] == null || i['reference_number'] === '' ? null : String(i['reference_number']).trim();
  const notes = i['notes'] == null || i['notes'] === '' ? null : String(i['notes']).trim();
  const rawAllocations = i['allocations'] as Record<string, unknown>[];
  const allocations = rawAllocations.map((a) => ({ installment_id: String(a['installment_id']), amount: Number(String(a['amount']).trim()) }));
  const { data, error } = await db.rpc('record_installment_payment', {
    p_account_id: accountId, p_admission_id: admissionId, p_amount: amount,
    p_payment_method: String(i['payment_method']), p_payment_date: String(i['payment_date']),
    p_reference_number: reference, p_notes: notes, p_allocations: JSON.stringify(allocations),
  });
  if (error) mapRpcError(error);
  const result = (data ?? {}) as Record<string, unknown>;
  const rawPayment = (result['payment'] ?? {}) as Record<string, unknown>;
  const rawAllocationsResult = (result['allocations'] ?? []) as Record<string, unknown>[];
  const rawInstallmentsResult = (result['installments'] ?? []) as Record<string, unknown>[];
  const payment: PaymentAllocationRow = { id: String(rawPayment['id'] ?? ''), account_id: String(rawPayment['account_id'] ?? accountId), payment_id: String(rawPayment['id'] ?? ''), installment_id: '', amount: toNumber(rawPayment['amount'] ?? amount), created_at: String(rawPayment['created_at'] ?? '') };
  const allocationRows: PaymentAllocationRow[] = rawAllocationsResult.map((a) => ({ id: String(a['id']), account_id: accountId, payment_id: String(a['payment_id']), installment_id: String(a['installment_id']), amount: toNumber(a['amount']), created_at: '' }));
  const installmentRows: FeeInstallmentRow[] = rawInstallmentsResult.map((inst) => ({ id: String(inst['id']), account_id: accountId, admission_id: admissionId, installment_number: Number(inst['installment_number']), amount: toNumber(inst['amount']), due_date: String(inst['due_date']), amount_paid: toNumber(inst['amount_paid']), status: inst['status'] as FeeInstallmentRow['status'], created_at: '', updated_at: '' }));
  const summary = await getStudentFeeSummary(db, accountId, admissionId);
  return { payment, allocations: allocationRows, installments: installmentRows, summary };
}