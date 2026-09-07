'use client';

// ============================================================
// PaymentReceiptDialog — printable receipt rendered directly from
// existing payment data (Phase 2A decision: NO receipt/invoice
// tables). Allocation lines come from payment_allocations; a null
// allocations list means "not known" and renders as an
// unallocated/legacy payment rather than pretending a split.
// Printing uses the browser print flow (Save as PDF friendly).
// ============================================================

import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  PaymentReceiptCard,
  type ReceiptAllocation,
  type ReceiptPayment,
} from './payment-receipt-card';

export type { ReceiptAllocation, ReceiptPayment } from './payment-receipt-card';

export interface PaymentReceiptDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  instituteName: string;
  studentName: string;
  batchName?: string | null;
  admissionCode?: string | null;
  payment: ReceiptPayment | null;
  /** Known allocation split; null/empty renders the legacy line. */
  allocations?: ReceiptAllocation[] | null;
  /** Fresh outstanding balance after this payment, if known. */
  outstanding?: number | null;
}

const PRINT_CSS = `@media print { body * { visibility: hidden !important; } #receipt-print-area, #receipt-print-area * { visibility: visible !important; } #receipt-print-area { position: absolute; inset: 0; margin: 0; padding: 24px; } }`;

export function PaymentReceiptDialog({
  open,
  onOpenChange,
  instituteName,
  studentName,
  batchName,
  admissionCode,
  payment,
  allocations,
  outstanding,
}: PaymentReceiptDialogProps) {
  const hasAllocations = !!allocations && allocations.length > 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <style dangerouslySetInnerHTML={{ __html: PRINT_CSS }} />
        <DialogHeader>
          <DialogTitle>Payment receipt</DialogTitle>
          <DialogDescription>
            Print or save as PDF for the student&apos;s records.
          </DialogDescription>
        </DialogHeader>
        {payment ? (
          <PaymentReceiptCard
            instituteName={instituteName}
            studentName={studentName}
            batchName={batchName}
            admissionCode={admissionCode}
            payment={payment}
            allocations={allocations}
            outstanding={outstanding}
          />
        ) : null}
        <div className="flex justify-end print:hidden">
          <Button type="button" onClick={() => window.print()}>
            <Printer className="size-4" /> Print receipt
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}