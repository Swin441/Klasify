// ============================================================
// PaymentReceiptCard — the printable receipt body, rendered directly
// from existing payment data (no receipt tables in V1). Purely
// presentational: PaymentReceiptDialog wraps this in a Dialog and
// owns the print flow.
// ============================================================

import { formatAdmissionDate } from '@/lib/admissions/ui';
import { formatCurrency } from '@/lib/currency';
import { paymentMethodLabel } from '@/lib/fees/ui';

export interface ReceiptAllocation {
  installment_number: number;
  amount: number;
}

export interface ReceiptPayment {
  amount: number;
  payment_date: string;
  payment_method: string;
  reference_number: string | null;
  notes: string | null;
}

export interface PaymentReceiptCardProps {
  instituteName: string;
  studentName: string;
  batchName?: string | null;
  admissionCode?: string | null;
  payment: ReceiptPayment;
  /** Known allocation split; null/empty renders the legacy line. */
  allocations?: ReceiptAllocation[] | null;
  /** Fresh outstanding balance after this payment, if known. */
  outstanding?: number | null;
}

export function PaymentReceiptCard({
  instituteName,
  studentName,
  batchName,
  admissionCode,
  payment,
  allocations,
  outstanding,
}: PaymentReceiptCardProps) {
  const hasAllocations = !!allocations && allocations.length > 0;
  return (
    <div
      id="receipt-print-area"
      className="rounded-lg border border-border p-4 text-sm"
    >
      <div className="border-b border-border pb-3 text-center">
        <p className="text-base font-semibold text-foreground">{instituteName}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">Fee payment receipt</p>
      </div>
      <dl className="mt-3 space-y-1.5">
        <Row label="Student" value={studentName} />
        {batchName ? <Row label="Batch" value={batchName} /> : null}
        {admissionCode ? <Row label="Admission" value={admissionCode} /> : null}
        <Row label="Date" value={formatAdmissionDate(payment.payment_date)} />
        <Row label="Receipt no." value={payment.reference_number || '—'} />
        <Row label="Amount paid" value={formatCurrency(payment.amount)} strong />
        <Row label="Method" value={paymentMethodLabel(payment.payment_method)} />
        {typeof outstanding === 'number' ? (
          <Row label="Outstanding" value={formatCurrency(outstanding)} />
        ) : null}
      </dl>
      <div className="mt-3 border-t border-border pt-2">
        {hasAllocations ? (
          <>
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
              Allocated to installments
            </p>
            <ul className="mt-1 space-y-0.5">
              {allocations!.map((allocation, index) => (
                <li key={index} className="flex justify-between">
                  <span>Installment {allocation.installment_number}</span>
                  <span className="font-medium">
                    {formatCurrency(allocation.amount)}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">
            Unallocated / lump-sum payment
          </p>
        )}
      </div>
      {payment.notes ? (
        <p className="mt-2 border-t border-border pt-2 text-xs text-muted-foreground">
          Note: {payment.notes}
        </p>
      ) : null}
    </div>
  );
}

function Row({
  label,
  value,
  strong,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd
        className={`min-w-0 break-words text-right ${
          strong ? 'font-semibold' : 'text-foreground'
        }`}
      >
        {value}
      </dd>
    </div>
  );
}