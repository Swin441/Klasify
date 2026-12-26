'use client';
import { apiFetch } from "@/lib/api-client";

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { formatCurrency } from '@/lib/currency';
import { todayLocalIsoDate } from '@/lib/admissions/ui';
import { PAYMENT_METHODS_LIST, type PaymentMethod } from '@/lib/fees/validation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

export type InstallmentForAllocation = {
  id: string;
  installment_number: number;
  amount: number;
  amount_paid: number;
  remaining: number;
  due_date: string;
  status: string;
};

export interface RecordInstallmentPaymentSheetProps {
  admissionId: string;
  studentName: string;
  installments: InstallmentForAllocation[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRecorded?: () => void;
}

const METHOD_OPTIONS: { value: PaymentMethod; label: string }[] = (
  PAYMENT_METHODS_LIST as readonly string[]
).map((value) => ({
  value: value as PaymentMethod,
  label: value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
}));

const AMOUNT_RE = /^\d+(\.\d{1,2})?$/;
const round2 = (value: number) => Math.round(value * 100) / 100;

function cleanAmount(value: string): string {
  return value.replace(/,/g, '').trim();
}

function parseAmount(value: string): number {
  const cleaned = cleanAmount(value);
  return AMOUNT_RE.test(cleaned) ? Number(cleaned) : NaN;
}

function allocationValue(allocations: Record<string, string>, id: string): number {
  const raw = allocations[id];
  if (raw === undefined || cleanAmount(raw) === '') return 0;
  const parsed = parseAmount(raw);
  return Number.isNaN(parsed) ? NaN : parsed;
}

export function RecordInstallmentPaymentSheet({
  admissionId,
  studentName,
  installments,
  open,
  onOpenChange,
  onRecorded,
}: RecordInstallmentPaymentSheetProps) {
  const [amount, setAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayLocalIsoDate());
  const [method, setMethod] = useState<PaymentMethod>(METHOD_OPTIONS[0]?.value ?? 'cash');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [allocations, setAllocations] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const openInstallments = useMemo(
    () =>
      installments
        .map((inst) => ({ ...inst, remaining: Math.max(0, round2(inst.amount - inst.amount_paid)) }))
        .filter((inst) => inst.remaining > 0)
        .sort((a, b) =>
          a.due_date === b.due_date
            ? a.installment_number - b.installment_number
            : a.due_date.localeCompare(b.due_date),
        ),
    [installments],
  );

  const paymentAmount = parseAmount(amount);

  // FIFO allocation SUGGESTION — convenience default only. Staff override every row
  // before confirming; the atomic RPC revalidates the final allocation.
  useEffect(() => {
    if (!open) return;
    if (Number.isNaN(paymentAmount) || paymentAmount <= 0) {
      setAllocations({});
      return;
    }
    const suggestion: Record<string, string> = {};
    let left = paymentAmount;
    for (const inst of openInstallments) {
      if (left <= 0) break;
      const share = round2(Math.min(inst.remaining, left));
      suggestion[inst.id] = String(share);
      left = round2(left - share);
    }
    setAllocations(suggestion);
  }, [amount, openInstallments, open, paymentAmount]);

  useEffect(() => {
    if (open) {
      setAmount('');
      setPaymentDate(todayLocalIsoDate());
      setMethod(METHOD_OPTIONS[0]?.value ?? 'cash');
      setReference('');
      setNotes('');
      setAllocations({});
      setSubmitting(false);
    }
  }, [open]);

  const validationError = useMemo(() => {
    if (Number.isNaN(paymentAmount) || paymentAmount <= 0) {
      return 'Enter a payment amount greater than zero.';
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate) || Number.isNaN(new Date(`${paymentDate}T00:00:00`).getTime())) {
      return 'Enter a valid payment date.';
    }
    let allocated = 0;
    for (const inst of openInstallments) {
      const value = allocationValue(allocations, inst.id);
      if (Number.isNaN(value) || value < 0) {
        return `Installment ${inst.installment_number}: enter a valid allocation amount.`;
      }
      if (value > inst.remaining) {
        return `Installment ${inst.installment_number}: allocation exceeds the remaining ${formatCurrency(inst.remaining)}.`;
      }
      allocated = round2(allocated + value);
    }
    if (round2(allocated) !== round2(paymentAmount)) {
      return `Allocated ${formatCurrency(allocated)} must equal the payment amount ${formatCurrency(paymentAmount)}.`;
    }
    return null;
  }, [paymentAmount, paymentDate, openInstallments, allocations]);

  const allocatedTotal = useMemo(
    () => round2(openInstallments.reduce((sum, inst) => sum + allocationValue(allocations, inst.id), 0)),
    [openInstallments, allocations],
  );
  const unallocatedTotal = Number.isNaN(paymentAmount) ? 0 : round2(paymentAmount - allocatedTotal);
  const canSubmit =
    !validationError && !submitting && openInstallments.length > 0 && Number.isFinite(paymentAmount);

  async function handleSubmit() {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const allocationList = openInstallments
        .map((inst) => ({ installment_id: inst.id, amount: allocationValue(allocations, inst.id) }))
        .filter((entry) => entry.amount > 0);
      const response = await apiFetch(`/api/students/${admissionId}/installments/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: paymentAmount,
          payment_method: method,
          payment_date: paymentDate,
          reference_number: reference.trim() || undefined,
          notes: notes.trim() || undefined,
          allocations: allocationList,
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        toast.error(payload?.error ?? 'Failed to record the payment.');
        return;
      }
      toast.success(`Recorded a payment of ${formatCurrency(paymentAmount)}.`);
      onOpenChange(false);
      onRecorded?.();
    } catch {
      toast.error('Network error. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Record payment</SheetTitle>
          <SheetDescription>
            Record a payment for {studentName} and allocate it across the installment plan. The
            suggested split follows due dates and can be adjusted before saving.
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-4 overflow-y-auto px-4">
          {openInstallments.length === 0 ? (
            <p className="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
              All installments in this plan are fully paid. There is nothing left to allocate.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="payment-amount">Amount</Label>
                  <Input
                    id="payment-amount"
                    inputMode="decimal"
                    placeholder="e.g. 50000"
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="payment-date">Payment date</Label>
                  <Input
                    id="payment-date"
                    type="date"
                    value={paymentDate}
                    onChange={(event) => setPaymentDate(event.target.value)}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="payment-method">Payment method</Label>
                  <Select value={method} onValueChange={(value) => setMethod(value as PaymentMethod)}>
                    <SelectTrigger id="payment-method">
                      <SelectValue placeholder="Select method" />
                    </SelectTrigger>
                    <SelectContent>
                      {METHOD_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="payment-reference">Reference number</Label>
                  <Input
                    id="payment-reference"
                    placeholder="Optional"
                    value={reference}
                    onChange={(event) => setReference(event.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="payment-notes">Notes</Label>
                <Textarea
                  id="payment-notes"
                  rows={2}
                  placeholder="Optional"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <p className="text-sm font-medium">Allocation</p>
                {openInstallments.map((inst) => (
                  <div key={inst.id} className="space-y-1 rounded-md border p-3">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-medium">
                        Installment {inst.installment_number}
                        {inst.status === 'partial' ? (
                          <span className="ml-1 text-xs font-normal text-muted-foreground">
                            (partially paid)
                          </span>
                        ) : null}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        Due {inst.due_date} · Remaining {formatCurrency(inst.remaining)}
                      </span>
                    </div>
                    <Input
                      inputMode="decimal"
                      placeholder="0"
                      value={allocations[inst.id] ?? ''}
                      onChange={(event) =>
                        setAllocations((prev) => ({ ...prev, [inst.id]: event.target.value }))
                      }
                    />
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
        <div className="space-y-3 border-t px-4 py-4">
          <div className="space-y-1 text-sm">
            <div className="flex justify-between">
              <span>Payment amount</span>
              <span className="font-medium">
                {formatCurrency(Number.isFinite(paymentAmount) ? paymentAmount : 0)}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Allocated</span>
              <span className="font-medium">{formatCurrency(allocatedTotal)}</span>
            </div>
            <div className="flex justify-between">
              <span>Unallocated</span>
              <span className="font-medium">
                {formatCurrency(Math.max(0, unallocatedTotal))}
              </span>
            </div>
          </div>
          {validationError && <p className="text-sm text-destructive">{validationError}</p>}
          <Button
            type="button"
            className="w-full"
            disabled={!canSubmit}
            onClick={handleSubmit}
          >
            {submitting ? 'Recording…' : 'Confirm payment'}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default RecordInstallmentPaymentSheet;

