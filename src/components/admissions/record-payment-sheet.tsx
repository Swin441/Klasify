'use client';
import { apiFetch } from "@/lib/api-client";

// Record Payment sheet on top of POST /api/admissions/[id]/payment.
// The endpoint's PaymentInput.amount_paid is the NEW cumulative total
// paid (the service re-derives payment_status and rejects amounts
// above total_fee), so this form blocks overpayments client-side via
// computePaymentTotals before a doomed request is ever sent, surfaces
// server validation errors inline, and hands the refreshed admission
// back through onSaved().

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { IndianRupee } from 'lucide-react';
import type { AdmissionDetailRow } from '@/lib/admissions/service';
import { computePaymentTotals, todayLocalIsoDate } from '@/lib/admissions/ui';
import { formatCurrency } from '@/lib/currency';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

interface RecordPaymentSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The admission to record against; null renders nothing. */
  admission: AdmissionDetailRow | null;
  /** False for viewer roles — the API rejects their writes anyway. */
  canEdit: boolean;
  /** Receives the updated admission row after a successful save. */
  onSaved: (admission: AdmissionDetailRow) => void;
}

function FeeStat({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div className="rounded-lg border border-border bg-muted/40 px-3 py-2">
      <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </p>
      <p
        className={`mt-0.5 text-sm font-semibold ${
          accent ? 'text-primary' : 'text-foreground'
        }`}
      >
        {value}
      </p>
    </div>
  );
}

export function RecordPaymentSheet({
  open,
  onOpenChange,
  admission,
  canEdit,
  onSaved,
}: RecordPaymentSheetProps) {
  const [amount, setAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState('');
  const [reference, setReference] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  // Reset the form each time the sheet opens (prop-driven sync).
  useEffect(() => {
    if (!open) return;
    setAmount('');
    setPaymentDate(todayLocalIsoDate());
    setReference('');
    setServerError(null);
    setSubmitting(false);
  }, [open]);

  const totalFee = Number(admission?.total_fee ?? 0);
  const currentPaid = Number(admission?.amount_paid ?? 0);
  const balance = Math.max(0, totalFee - currentPaid);

  const totals = computePaymentTotals(totalFee, currentPaid, amount);
  const amountError = totals.ok ? null : totals.error;

  async function handleSubmit() {
    if (!admission || !totals.ok || submitting) return;
    setSubmitting(true);
    setServerError(null);
    try {
      // amount_paid carries the NEW cumulative total; optional fields
      // are only sent when filled so omitted values keep their stored
      // state (PATCH-style semantics on the payment endpoint).
      const resp = await apiFetch(`/api/admissions/${admission.id}/payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount_paid: totals.newTotalPaid,
          ...(paymentDate ? { payment_date: paymentDate } : {}),
          ...(reference.trim() ? { payment_reference: reference.trim() } : {}),
        }),
      });
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(
          body?.error ?? `Could not record the payment (HTTP ${resp.status})`,
        );
      }
      toast.success('Payment recorded');
      onSaved(body.admission as AdmissionDetailRow);
      onOpenChange(false);
    } catch (error) {
      setServerError(
        error instanceof Error ? error.message : 'Could not record the payment',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="sm:max-w-md" aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <IndianRupee className="size-4 text-primary" />
            Record payment
          </SheetTitle>
          {admission?.contact ? (
            <p className="text-sm text-muted-foreground">
              {admission.contact.name || admission.contact.phone}
            </p>
          ) : null}
        </SheetHeader>

        {admission ? (
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
            <div className="grid grid-cols-3 gap-2">
              <FeeStat label="Total fee" value={formatCurrency(totalFee)} />
              <FeeStat label="Paid" value={formatCurrency(currentPaid)} />
              <FeeStat label="Balance" value={formatCurrency(balance)} accent />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="payment-amount">Amount received *</Label>
              <Input
                id="payment-amount"
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                placeholder={`Max ${balance}`}
                value={amount}
                disabled={!canEdit || submitting}
                onChange={(event) => setAmount(event.target.value)}
                aria-invalid={Boolean(amount && amountError)}
              />
              {amountError ? (
                <p className="text-xs text-red-400">{amountError}</p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Enter the amount collected now — it is added to{' '}
                  {formatCurrency(currentPaid)} already paid.
                </p>
              )}
            </div>

            <div className="grid gap-2">
              <Label htmlFor="payment-date">Payment date</Label>
              <Input
                id="payment-date"
                type="date"
                value={paymentDate}
                disabled={!canEdit || submitting}
                onChange={(event) => setPaymentDate(event.target.value)}
              />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="payment-reference">Reference</Label>
              <Input
                id="payment-reference"
                placeholder="UPI ref, receipt no…"
                maxLength={200}
                value={reference}
                disabled={!canEdit || submitting}
                onChange={(event) => setReference(event.target.value)}
              />
            </div>

            {totals.ok ? (
              <p className="rounded-lg bg-primary/10 px-3 py-2 text-xs text-primary">
                New total paid {formatCurrency(totals.newTotalPaid)} · Remaining{' '}
                {formatCurrency(totals.balanceAfter)}
              </p>
            ) : null}

            {serverError ? (
              <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                {serverError}
              </p>
            ) : null}

            <div className="mt-auto flex gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                onClick={() => onOpenChange(false)}
                disabled={submitting}
              >
                Cancel
              </Button>
              <Button
                type="button"
                className="flex-1"
                onClick={() => void handleSubmit()}
                disabled={!canEdit || submitting || !totals.ok}
              >
                {submitting ? 'Saving…' : 'Record payment'}
              </Button>
            </div>

            {!canEdit ? (
              <p className="text-center text-xs text-muted-foreground">
                Your role is read-only — ask an admin or agent to record payments.
              </p>
            ) : null}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
