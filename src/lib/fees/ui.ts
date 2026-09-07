// ============================================================
// Fees UI helpers — pure, unit-testable, no I/O.
//
// Client-side helpers for the Phase 6 student fees & payments drawer
// (src/components/fees). Same convention as src/lib/attendance/ui.ts:
// functions are total, never throw on bad input, and only shape data
// the fees API already scoped to the authenticated account. All
// security and money math stay server-side.
// ============================================================

import type { PaymentMethod } from './validation'
import type { PaymentRow } from './service'

/** Human labels for the ledger's payment methods (Indian market). */
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Cash',
  upi: 'UPI',
  bank_transfer: 'Bank Transfer',
  card: 'Card',
  other: 'Other',
};

const METHOD_BADGES: Record<PaymentMethod, string> = {
  cash: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  upi: 'border-violet-500/40 bg-violet-500/15 text-violet-600 dark:text-violet-400',
  bank_transfer: 'border-sky-500/40 bg-sky-500/15 text-sky-600 dark:text-sky-400',
  card: 'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-400',
  other: 'border-border bg-muted text-muted-foreground',
};

/**
 * Display label for a payment method. Unknown values fall back to
 * 'Other' so a future method value can never crash a render.
 */
export function paymentMethodLabel(method: unknown): string {
  return PAYMENT_METHOD_LABELS[method as PaymentMethod] ?? 'Other';
}

/**
 * Badge className for a payment method. Unknown values get the
 * neutral style, mirroring paymentMethodLabel's tolerance.
 */
export function paymentMethodBadgeClass(method: unknown): string {
  return METHOD_BADGES[method as PaymentMethod] ?? METHOD_BADGES.other;
}

/**
 * Newest receipts first. Primary key is the payment date ('YYYY-MM-DD'
 * compares correctly as a plain string), tie-broken by created_at so
 * two same-day payments keep their insertion order. Returns a new
 * array; the input is never mutated. The service already orders, this
 * is the client-side safety net after any local state juggling.
 */
export function sortPaymentsDesc<T extends PaymentRow>(
  rows: readonly T[],
): T[] {
  return [...rows].sort((a, b) => {
    if (a.payment_date !== b.payment_date) {
      return a.payment_date < b.payment_date ? 1 : -1;
    }
    if (a.created_at !== b.created_at) {
      return a.created_at < b.created_at ? 1 : -1;
    }
    return 0;
  });
}