// ============================================================
// Installment presentation helpers (UI-only).
//
// These helpers derive display-only state (overdue / due today /
// upcoming) from the stored installment state + due dates. They are
// NOT accounting logic: financial truth lives in the database
// (payments -> payment_allocations -> fee_installments.amount_paid)
// and is exposed through the installment APIs. Nothing here mutates
// or persists data, and FIFO/ordering is never treated as truth.
// ============================================================

export type InstallmentDisplayStatus =
  | 'paid'
  | 'partially_paid'
  | 'overdue'
  | 'due_today'
  | 'upcoming';

export interface InstallmentDisplayStatusInput {
  /** Stored DB status: 'pending' | 'partial' | 'paid' */
  status: string;
  /** Stored due date as YYYY-MM-DD */
  due_date: string;
}

/** Zero out the time component so day comparisons are exact. */
function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Parse a YYYY-MM-DD string as a local calendar date (no UTC shift). Returns null when invalid. */
function parseLocalDate(dateStr: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateStr ?? '').trim());
  if (!match) return null;
  const time = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
  return Number.isNaN(time) ? null : time;
}

/**
 * Derive the UI presentation status for one installment.
 *
 * Stored statuses win ('paid' / 'partial'); for 'pending' installments the
 * due date determines overdue / due-today / upcoming. Invalid dates are
 * treated as upcoming (never silently as overdue).
 */
export function getInstallmentDisplayStatus(
  installment: InstallmentDisplayStatusInput,
  today: Date = new Date(),
): InstallmentDisplayStatus {
  if (installment.status === 'paid') return 'paid';
  if (installment.status === 'partial') return 'partially_paid';

  const due = parseLocalDate(installment.due_date);
  if (due === null) return 'upcoming';

  const todayTime = startOfLocalDay(today);
  if (due < todayTime) return 'overdue';
  if (due === todayTime) return 'due_today';
  return 'upcoming';
}

export const INSTALLMENT_STATUS_META: Record<
  InstallmentDisplayStatus,
  { label: string; badgeClass: string }
> = {
  paid: { label: 'Paid', badgeClass: 'bg-emerald-100 text-emerald-700' },
  partially_paid: { label: 'Partially Paid', badgeClass: 'bg-amber-100 text-amber-700' },
  overdue: { label: 'Overdue', badgeClass: 'bg-red-100 text-red-700' },
  due_today: { label: 'Due Today', badgeClass: 'bg-orange-100 text-orange-700' },
  upcoming: { label: 'Upcoming', badgeClass: 'bg-muted text-muted-foreground' },
};

/**
 * The next installment that still needs money, ordered by due date then
 * installment number (deterministic tie-break). Returns null when every
 * installment is fully paid or the list is empty.
 */
export function getNextDueInstallment<
  T extends { status: string; due_date: string; installment_number: number },
>(installments: T[]): T | null {
  const open = installments.filter((i) => i.status !== 'paid');
  if (open.length === 0) return null;
  return [...open].sort((a, b) => {
    const byDate = (a.due_date ?? '').localeCompare(b.due_date ?? '');
    if (byDate !== 0) return byDate;
    return a.installment_number - b.installment_number;
  })[0];
}

// ============================================================
// Form-draft helpers (client-side guards only).
//
// These mirror the backend's UX-level validation so staff get fast
// feedback. The database RPC / API remain the single authority; a
// draft that passes here can still be rejected server-side.
// ============================================================

/** Round to 2 decimals using integer cents (avoids float drift). */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface PlanDraftRow {
  /** Display-only; rows are auto-numbered 1..n by the form. */
  amount: string;
  due_date: string;
}

/**
 * Validate an installment-plan draft against the admission total fee.
 * Returns null when the draft is valid, else a human-readable error.
 */
export function validatePlanDraft(
  rows: PlanDraftRow[],
  totalFee: number,
): string | null {
  if (!Array.isArray(rows) || rows.length === 0) {
    return 'Add at least one installment';
  }
  let plannedCents = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const raw = String(rows[i].amount ?? '').trim();
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
      return `Installment ${i + 1}: enter a positive amount (max 2 decimals)`;
    }
    const value = Number(raw);
    if (!(value > 0)) {
      return `Installment ${i + 1}: amount must be greater than zero`;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(rows[i].due_date ?? '').trim())) {
      return `Installment ${i + 1}: choose a valid due date`;
    }
    plannedCents += Math.round(value * 100);
  }
  const planned = plannedCents / 100;
  if (round2(planned) !== round2(totalFee)) {
    return `Planned total ${planned.toFixed(2)} must equal the total fee ${round2(totalFee).toFixed(2)}`;
  }
  return null;
}

/** Sum of a plan draft, in 2-decimal safety. */
export function planDraftTotal(rows: PlanDraftRow[]): number {
  return (
    rows.reduce(
      (sum, row) => sum + Math.round(Number(String(row.amount ?? '0').trim() || '0') * 100),
      0,
    ) / 100
  );
}

export interface OpenInstallment {
  id: string;
  status: string;
  amount: number;
  amount_paid: number;
  due_date: string;
  installment_number: number;
}

/**
 * Client-side FIFO suggestion for the payment form (display only).
 * The authoritative suggestion endpoint may be used instead; this
 * fallback never persists anything.
 */
export function fifoSuggestion(
  installments: OpenInstallment[],
  paymentAmount: number,
): Array<{ installment_id: string; amount: number }> {
  let remainingBudget = Math.round(paymentAmount * 100);
  const out: Array<{ installment_id: string; amount: number }> = [];
  const open = installments
    .filter((i) => i.status !== 'paid' && remainingBudget > 0)
    .sort(
      (a, b) =>
        (a.due_date ?? '').localeCompare(b.due_date ?? '') ||
        a.installment_number - b.installment_number,
    );
  for (const inst of open) {
    const instRemaining = Math.round((inst.amount - inst.amount_paid) * 100);
    const take = Math.min(instRemaining, remainingBudget);
    if (take > 0) {
      out.push({ installment_id: inst.id, amount: take / 100 });
      remainingBudget -= take;
    }
    if (remainingBudget <= 0) break;
  }
  return out;
}

export interface AllocationDraft {
  installment_id: string;
  amount: string;
}

/**
 * Validate a manual allocation draft against the payment amount and
 * the plan's open installments. Returns null when valid.
 */
export function validateAllocationDraft(
  openInstallments: OpenInstallment[],
  paymentAmount: string,
  allocations: AllocationDraft[],
): string | null {
  const amountRaw = String(paymentAmount ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(amountRaw) || !(Number(amountRaw) > 0)) {
    return 'Enter a payment amount greater than zero (max 2 decimals)';
  }
  const amountCents = Math.round(Number(amountRaw) * 100);

  const byId = new Map(openInstallments.map((i) => [i.id, i]));
  const seen = new Set<string>();
  let allocatedCents = 0;
  for (const alloc of allocations) {
    const inst = byId.get(alloc.installment_id);
    if (!inst) return 'Allocation references an installment outside this plan';
    if (seen.has(alloc.installment_id)) {
      return 'Each installment can only be allocated once per payment';
    }
    seen.add(alloc.installment_id);
    const raw = String(alloc.amount ?? '').trim();
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
      return `Installment ${inst.installment_number}: enter a positive amount (max 2 decimals)`;
    }
    const value = Number(raw);
    if (!(value > 0)) {
      return `Installment ${inst.installment_number}: allocation must be greater than zero`;
    }
    const remaining = Math.round((inst.amount - inst.amount_paid) * 100);
    if (Math.round(value * 100) > remaining) {
      return `Installment ${inst.installment_number}: allocation exceeds the remaining ${round2(remaining / 100).toFixed(2)}`;
    }
    allocatedCents += Math.round(value * 100);
  }
  if (allocatedCents !== amountCents) {
    return `Allocated ${(allocatedCents / 100).toFixed(2)} must equal the payment amount ${(amountCents / 100).toFixed(2)}`;
  }
  return null;
}
