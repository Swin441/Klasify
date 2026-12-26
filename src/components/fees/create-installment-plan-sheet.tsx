'use client';
import { apiFetch } from "@/lib/api-client";

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { formatCurrency } from '@/lib/currency';
import { todayLocalIsoDate } from '@/lib/admissions/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

type PlanRow = {
  installment_number: number;
  amount: string;
  due_date: string;
};

const AMOUNT_RE = /^\d+(\.\d{1,2})?$/;
const round2 = (value: number) => Math.round(value * 100) / 100;

function parseAmount(value: string): number {
  const cleaned = value.replace(/,/g, '').trim();
  return AMOUNT_RE.test(cleaned) ? Number(cleaned) : NaN;
}

function isValidDate(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(new Date(`${value}T00:00:00`).getTime())
  );
}

export interface CreateInstallmentPlanSheetProps {
  admissionId: string;
  studentName: string;
  totalFee: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: () => void;
}

export function CreateInstallmentPlanSheet({
  admissionId,
  studentName,
  totalFee,
  open,
  onOpenChange,
  onCreated,
}: CreateInstallmentPlanSheetProps) {
  const [rows, setRows] = useState<PlanRow[]>([
    { installment_number: 1, amount: '', due_date: todayLocalIsoDate() },
  ]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setRows([{ installment_number: 1, amount: '', due_date: todayLocalIsoDate() }]);
      setSaving(false);
    }
  }, [open]);

  const validationError = useMemo(() => {
    if (rows.length === 0) return 'Add at least one installment.';
    for (let i = 0; i < rows.length; i += 1) {
      const amount = parseAmount(rows[i].amount);
      if (Number.isNaN(amount) || amount <= 0) {
        return `Installment ${i + 1}: enter an amount greater than zero.`;
      }
      if (!isValidDate(rows[i].due_date)) {
        return `Installment ${i + 1}: enter a valid due date.`;
      }
    }
    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i].installment_number !== i + 1) {
        return 'Installment numbers must be contiguous starting from 1.';
      }
    }
    const planned = round2(rows.reduce((sum, row) => sum + parseAmount(row.amount), 0));
    if (round2(planned) !== round2(totalFee)) {
      return `Planned total ${formatCurrency(planned)} must equal the total fee ${formatCurrency(totalFee)}.`;
    }
    return null;
  }, [rows, totalFee]);

  const plannedTotal = useMemo(
    () => round2(rows.reduce((sum, row) => sum + (parseAmount(row.amount) || 0), 0)),
    [rows],
  );
  const remainingToAllocate = round2(totalFee - plannedTotal);

  function updateRow(index: number, patch: Partial<PlanRow>) {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function addRow() {
    setRows((prev) => [
      ...prev,
      { installment_number: prev.length + 1, amount: '', due_date: todayLocalIsoDate() },
    ]);
  }

  function removeRow(index: number) {
    setRows((prev) =>
      prev.filter((_, i) => i !== index).map((row, i) => ({ ...row, installment_number: i + 1 })),
    );
  }

  async function handleSubmit() {
    if (validationError || saving) return;
    setSaving(true);
    try {
      const response = await apiFetch(`/api/students/${admissionId}/installments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          installments: rows.map((row) => ({
            installment_number: row.installment_number,
            amount: parseAmount(row.amount),
            due_date: row.due_date,
          })),
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        toast.error(payload?.error ?? 'Failed to create the installment plan.');
        return;
      }
      toast.success('Installment plan created.');
      onOpenChange(false);
      onCreated?.();
    } catch {
      toast.error('Network error. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Create installment plan</SheetTitle>
          <SheetDescription>
            Split the total fee for {studentName} into installments with due dates. The planned
            total must equal the total fee.
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-3 overflow-y-auto px-4">
          {rows.map((row, index) => (
            <div key={row.installment_number} className="space-y-2 rounded-md border p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">Installment {row.installment_number}</span>
                {rows.length > 1 && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => removeRow(index)}>
                    Remove
                  </Button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor={`plan-amount-${row.installment_number}`}>Amount</Label>
                  <Input
                    id={`plan-amount-${row.installment_number}`}
                    inputMode="decimal"
                    placeholder="e.g. 40000"
                    value={row.amount}
                    onChange={(event) => updateRow(index, { amount: event.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`plan-due-${row.installment_number}`}>Due date</Label>
                  <Input
                    id={`plan-due-${row.installment_number}`}
                    type="date"
                    value={row.due_date}
                    onChange={(event) => updateRow(index, { due_date: event.target.value })}
                  />
                </div>
              </div>
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" onClick={addRow}>
            Add installment
          </Button>
        </div>
        <div className="space-y-3 border-t px-4 py-4">
          <div className="space-y-1 text-sm">
            <div className="flex justify-between">
              <span>Total fee</span>
              <span className="font-medium">{formatCurrency(totalFee)}</span>
            </div>
            <div className="flex justify-between">
              <span>Planned</span>
              <span className="font-medium">{formatCurrency(plannedTotal)}</span>
            </div>
            <div className="flex justify-between">
              <span>Remaining to allocate</span>
              <span className="font-medium">{formatCurrency(Math.max(0, remainingToAllocate))}</span>
            </div>
          </div>
          {validationError && <p className="text-sm text-destructive">{validationError}</p>}
          <Button
            type="button"
            className="w-full"
            disabled={Boolean(validationError) || saving}
            onClick={handleSubmit}
          >
            {saving ? 'Creating…' : 'Create plan'}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default CreateInstallmentPlanSheet;

