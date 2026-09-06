// ============================================================
// Fee installment validation — pure, unit-testable, no I/O.
//
// Validates the installment plan and payment allocation domain on
// top of the schema created by migration 051_fee_installments.sql:
//
//   fee_installments     — installment plan rows
//   payment_allocations  — payment distribution records
//
// Money rules (mirroring the DB CHECKs, which remain the final
// boundary):
//   - installment amount > 0
//   - installment amount_paid >= 0 and <= amount
//   - allocation amount > 0
//   - sum of allocations = payment amount
//   - allocation amount <= installment remaining balance
//   - sum of installment amounts = admission total_fee
//
// Every validator returns `null` when the value is valid, or a
// human-readable error string — same convention as
// src/lib/fees/validation.ts.
// ============================================================

import { isValidUuid } from '../deals/validation';

// ------------------------------------------------------------
// Field limits
// ------------------------------------------------------------

const MAX_INSTALLMENTS = 24;

// ------------------------------------------------------------
// UUID helper
// ------------------------------------------------------------

function validateRequiredUuid(value: unknown, field: string): string | null {
  if (!isValidUuid(value)) return `${field} is required`;
  return null;
}

// ------------------------------------------------------------
// Individual field validators
// ------------------------------------------------------------

export function validateInstallmentNumber(value: unknown): string | null {
  if (value === undefined || value === null || value === '') {
    return 'installment number is required';
  }
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < 1) {
    return 'installment number must be a positive integer';
  }
  return null;
}

export function validateInstallmentAmount(value: unknown): string | null {
  if (value === undefined || value === null || value === '') {
    return 'installment amount is required';
  }
  const amount = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(amount)) {
    return 'installment amount must be a number';
  }
  if (amount <= 0) {
    return 'installment amount must be greater than zero';
  }
  if (Math.round(amount * 100) !== Number((amount * 100).toFixed(6))) {
    return 'installment amount can have at most two decimal places';
  }
  return null;
}

export function validateDueDate(value: unknown): string | null {
  if (value === undefined || value === null || value === '') {
    return 'due date is required';
  }
  if (typeof value !== 'string') {
    return 'due date must be a string';
  }
  const isoRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!isoRegex.test(value)) {
    return 'due date must be YYYY-MM-DD';
  }
  const [y, m, d] = value.split('-').map(Number);
  const utcDate = new Date(Date.UTC(y, m - 1, d));
  if (
    utcDate.getUTCFullYear() !== y ||
    utcDate.getUTCMonth() + 1 !== m ||
    utcDate.getUTCDate() !== d
  ) {
    return 'due date must be a valid date';
  }
  return null;
}

export function validateAllocationAmount(value: unknown): string | null {
  if (value === undefined || value === null || value === '') {
    return 'allocation amount is required';
  }
  const amount = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(amount)) {
    return 'allocation amount must be a number';
  }
  if (amount <= 0) {
    return 'allocation amount must be greater than zero';
  }
  if (Math.round(amount * 100) !== Number((amount * 100).toFixed(6))) {
    return 'allocation amount can have at most two decimal places';
  }
  return null;
}

// ------------------------------------------------------------
// Input shapes
// ------------------------------------------------------------

export interface InstallmentInput {
  installment_number: unknown;
  amount: unknown;
  due_date: unknown;
}

export interface AllocationInput {
  installment_id: unknown;
  amount: unknown;
}

export interface CreateInstallmentPlanInput {
  installments: unknown;
}

export interface RecordInstallmentPaymentInput {
  amount: unknown;
  payment_method: unknown;
  payment_date: unknown;
  reference_number?: unknown;
  notes?: unknown;
  allocations: unknown;
}

// ------------------------------------------------------------
// Composite validators
// ------------------------------------------------------------

export function validateInstallmentInput(input: unknown): string | null {
  if (input == null || typeof input !== 'object') {
    return 'installment is required';
  }
  const i = input as Record<string, unknown>;
  const numberError = validateInstallmentNumber(i['installment_number']);
  if (numberError) return numberError;
  const amountError = validateInstallmentAmount(i['amount']);
  if (amountError) return amountError;
  const dateError = validateDueDate(i['due_date']);
  if (dateError) return dateError;
  return null;
}

export function validateAllocationInput(input: unknown): string | null {
  if (input == null || typeof input !== 'object') {
    return 'allocation is required';
  }
  const a = input as Record<string, unknown>;
  const idError = validateRequiredUuid(a['installment_id'], 'installment_id');
  if (idError) return idError;
  const amountError = validateAllocationAmount(a['amount']);
  if (amountError) return amountError;
  return null;
}

export function validateCreateInstallmentPlanInput(
  input: unknown,
  totalFee: number,
): string | null {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) {
    return 'installments are required';
  }
  const i = input as Record<string, unknown>;
  const rawInstallments = i['installments'];
  if (!Array.isArray(rawInstallments) || rawInstallments.length === 0) {
    return 'at least one installment is required';
  }
  if (rawInstallments.length > MAX_INSTALLMENTS) {
    return `at most ${MAX_INSTALLMENTS} installments are allowed`;
  }

  for (let idx = 0; idx < rawInstallments.length; idx++) {
    const err = validateInstallmentInput(rawInstallments[idx]);
    if (err) return `installment ${idx + 1}: ${err}`;
  }

  const numbers = rawInstallments.map(
    (inst) => Number((inst as Record<string, unknown>)['installment_number']),
  );
  const uniqueNumbers = new Set(numbers);
  if (uniqueNumbers.size !== numbers.length) {
    return 'installment numbers must be unique';
  }

  const sortedNumbers = [...numbers].sort((a, b) => a - b);
  for (let idx = 0; idx < sortedNumbers.length; idx++) {
    if (sortedNumbers[idx] !== idx + 1) {
      return 'installment numbers must form a contiguous sequence starting at 1';
    }
  }

  const total = rawInstallments.reduce(
    (sum, inst) => sum + Number((inst as Record<string, unknown>)['amount']),
    0,
  );
  if (Math.round(total * 100) !== Math.round(totalFee * 100)) {
    return `installment total (${total}) must equal the admission total fee (${totalFee})`;
  }

  return null;
}

export function validateRecordInstallmentPaymentInput(
  input: unknown,
): string | null {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) {
    return 'input is missing';
  }
  const i = input as Record<string, unknown>;

  const amount = i['amount'];
  if (amount === undefined || amount === null || amount === '') {
    return 'amount is required';
  }
  const amountNum = typeof amount === 'number' ? amount : Number(String(amount).trim());
  if (!Number.isFinite(amountNum)) {
    return 'amount must be a number';
  }
  if (amountNum <= 0) {
    return 'amount must be greater than zero';
  }
  if (Math.round(amountNum * 100) !== Number((amountNum * 100).toFixed(6))) {
    return 'amount can have at most two decimal places';
  }

  const method = i['payment_method'];
  if (method === undefined || method === null || method === '') {
    return 'payment method is required';
  }
  const validMethods = ['cash', 'upi', 'bank_transfer', 'card', 'other'];
  if (typeof method !== 'string' || !validMethods.includes(method)) {
    return `payment method must be one of: ${validMethods.join(', ')}`;
  }

  const dateError = validateDueDate(i['payment_date']);
  if (dateError) return dateError;

  const ref = i['reference_number'];
  if (ref !== undefined && ref !== null && ref !== '') {
    if (typeof ref !== 'string') return 'reference number must be text';
    if (ref.trim().length > 200) {
      return 'reference number must be 200 characters or fewer';
    }
  }

  const notes = i['notes'];
  if (notes !== undefined && notes !== null && notes !== '') {
    if (typeof notes !== 'string') return 'notes must be text';
    if (notes.trim().length > 5000) {
      return 'notes must be 5000 characters or fewer';
    }
  }

  const rawAllocations = i['allocations'];
  if (!Array.isArray(rawAllocations)) {
    return 'allocations must be an array';
  }

  // Empty allocations are allowed (backward compatible with legacy payments)
  if (rawAllocations.length > 0) {
    for (let idx = 0; idx < rawAllocations.length; idx++) {
      const err = validateAllocationInput(rawAllocations[idx]);
      if (err) return `allocation ${idx + 1}: ${err}`;
    }

    const installmentIds = rawAllocations.map(
      (a) => (a as Record<string, unknown>)['installment_id'],
    );
    const uniqueIds = new Set(installmentIds);
    if (uniqueIds.size !== installmentIds.length) {
      return 'each installment can be allocated only once per payment';
    }

    const allocTotal = rawAllocations.reduce(
      (sum, a) => sum + Number((a as Record<string, unknown>)['amount']),
      0,
    );
    if (Math.round(allocTotal * 100) !== Math.round(amountNum * 100)) {
      return `allocation total (${allocTotal}) must equal payment amount (${amountNum})`;
    }
  }

  return null;
}