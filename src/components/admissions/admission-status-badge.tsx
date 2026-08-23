'use client';

// ============================================================
// Admission + payment status badges for the Phase 3 admissions UI.
//
// Only the values that actually exist in the domain are mapped:
//   admission → admitted | cancelled   (validation.ts / migration 042)
//   payment   → pending | partial | paid
// Unknown values fall back to the neutral chip instead of crashing,
// so a future enum addition degrades gracefully.
//
// Visual semantics follow the existing CRM chips (deal-detail-sheet,
// follow-ups): green = success, amber = attention, red = destructive,
// muted = neutral. The accent-tinted "primary" classes keep the
// badges on whatever account accent is active.
// ============================================================

const CHIP_BASE =
  'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize';

const ADMISSION_STATUS_CLASS: Record<string, string> = {
  admitted: 'bg-emerald-500/10 text-emerald-400',
  cancelled: 'bg-red-500/15 text-red-400',
};

const PAYMENT_STATUS_CLASS: Record<string, string> = {
  paid: 'bg-emerald-500/10 text-emerald-400',
  partial: 'bg-amber-500/10 text-amber-300',
  pending: 'bg-muted text-muted-foreground',
};

function StatusChip({
  value,
  classMap,
  fallbackLabel,
}: {
  value?: string | null;
  classMap: Record<string, string>;
  fallbackLabel: string;
}) {
  const key = value ?? '';
  return (
    <span className={`${CHIP_BASE} ${classMap[key] ?? 'bg-muted text-muted-foreground'}`}>
      {key || fallbackLabel}
    </span>
  );
}

export function AdmissionStatusBadge({ status }: { status?: string | null }) {
  return (
    <StatusChip
      value={status}
      classMap={ADMISSION_STATUS_CLASS}
      fallbackLabel='Unknown'
    />
  );
}

export function PaymentStatusBadge({
  paymentStatus,
}: {
  paymentStatus?: string | null;
}) {
  return (
    <StatusChip
      value={paymentStatus}
      classMap={PAYMENT_STATUS_CLASS}
      fallbackLabel='Unknown'
    />
  );
}
