'use client';
import { apiFetch } from "@/lib/api-client";

// ============================================================
// StudentFeesDrawer — right-side sheet with one student's fee
// ledger (Phase 6 MVP).
//
// Data comes exclusively from the account-scoped endpoints
//   GET /api/students/[admissionId]/fees      (authoritative totals)
//   GET /api/students/[admissionId]/payments  (receipt history)
//   POST /api/students/[admissionId]/payments (record one receipt)
// Ownership is enforced server-side; a foreign or unknown admission
// yields 404 and renders as a plain error state here.
//
// The summary numbers are rendered exactly as the service returns
// them — no client-side money math beyond display formatting. The
// record-payment form reuses computePaymentTotals() purely as a
// client-side guard against a guaranteed-to-fail request; the server
// remains the authority. State resets whenever the open flag or the
// selected student changes.
// ============================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BadgeCheck,
  CalendarDays,
  Loader2,
  Receipt,
  RotateCcw,
  SearchX,
  TriangleAlert,
  Wallet,
} from 'lucide-react';
import { toast } from 'sonner';
import type { AdmissionDetailRow } from '@/lib/admissions/service';
import {
  computePaymentTotals,
  formatAdmissionDate,
  todayLocalIsoDate,
} from '@/lib/admissions/ui';
import type { RecordPaymentInput } from '@/lib/fees/service';
import type { PaymentRow } from '@/lib/fees/service';
import type { StudentFeeSummary } from '@/lib/fees/service';
import {
  paymentMethodBadgeClass,
  paymentMethodLabel,
  sortPaymentsDesc,
} from '@/lib/fees/ui';
import { PAYMENT_METHODS_LIST } from '@/lib/fees/validation';
import type { PaymentMethod } from '@/lib/fees/validation';
import { formatCurrency } from '@/lib/currency';
import {
  INSTALLMENT_STATUS_META,
  getInstallmentDisplayStatus,
  getNextDueInstallment,
} from '@/lib/fees/installments-ui';
import type {
  InstallmentPlan,
  InstallmentWithRemaining,
} from '@/lib/fees/installments-service';
import { CreateInstallmentPlanSheet } from '@/components/fees/create-installment-plan-sheet';
import { RecordInstallmentPaymentSheet } from '@/components/fees/record-installment-payment-sheet';
import { PaymentReceiptDialog } from '@/components/fees/payment-receipt-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

const SELECT_CLASS =
  'h-9 rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60';

type PaymentRowWithAllocations = PaymentRow & {
  allocations?: { installment_number: number; amount: number }[];
};

interface StudentFeesDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The admission whose ledger should be shown; null renders nothing. */
  admission: AdmissionDetailRow | null;
  /** False hides mutating actions (viewer roles). */
  canEdit: boolean;
  /** Account currency preference; falls back to INR. */
  defaultCurrency?: string | null;
}

function FeeStat({
  label,
  value,
  className = 'text-foreground',
}: {
  label: string;
  value: string;
  className?: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-muted/40 px-2 py-2 text-center">
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
        {label}
      </p>
      <p className={`mt-0.5 text-sm font-semibold ${className}`}>{value}</p>
    </div>
  );
}

export function StudentFeesDrawer({
  open,
  onOpenChange,
  admission,
  canEdit,
  defaultCurrency,
}: StudentFeesDrawerProps) {
  const [summary, setSummary] = useState<StudentFeeSummary | null>(null);
  const [payments, setPayments] = useState<PaymentRowWithAllocations[]>([]);
  const [plan, setPlan] = useState<InstallmentPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  // Guards against out-of-order responses when switching students fast.
  const requestRef = useRef(0);

  // Installment UI state.
  const [createPlanOpen, setCreatePlanOpen] = useState(false);
  const [paymentSheetOpen, setPaymentSheetOpen] = useState(false);
  const [receiptPayment, setReceiptPayment] = useState<PaymentRowWithAllocations | null>(null);

  // Record-payment form state.
  const [amount, setAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const currency = defaultCurrency || 'INR';
  const admissionId = admission?.id ?? null;

  const loadLedger = useCallback(async () => {
    if (!admissionId) return;
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const [summaryResp, paymentsResp, planResp] = await Promise.all([
        fetch(`/api/students/${encodeURIComponent(admissionId)}/fees`),
        fetch(`/api/students/${encodeURIComponent(admissionId)}/payments`),
        fetch(`/api/students/${encodeURIComponent(admissionId)}/installments`),
      ]);
      const summaryBody = (await summaryResp.json().catch(() => null)) as
        | { summary?: StudentFeeSummary; error?: string }
        | null;
      const paymentsBody = (await paymentsResp.json().catch(() => null)) as
        | { payments?: PaymentRowWithAllocations[]; error?: string }
        | null;
      const planBody = (await planResp.json().catch(() => null)) as
        | { plan?: InstallmentPlan; error?: string }
        | null;
      if (requestRef.current !== requestId) return;
      if (!summaryResp.ok || !summaryBody?.summary) {
        throw new Error(
          summaryBody?.error ??
            `Could not load the fee summary (HTTP ${summaryResp.status})`,
        );
      }
      if (!paymentsResp.ok) {
        throw new Error(
          paymentsBody?.error ??
            `Could not load payment history (HTTP ${paymentsResp.status})`,
        );
      }
      setSummary(summaryBody.summary);
      setPayments(paymentsBody?.payments ?? []);
      setPlan(planBody?.plan ?? null);
      setError(null);
    } catch (err) {
      if (requestRef.current !== requestId) return;
      setError(
        err instanceof Error ? err.message : 'Could not load fee details',
      );
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [admissionId]);

  useEffect(() => {
    // Clear immediately so a previously viewed student's data can
    // never flash while the new request is in flight.
    setSummary(null);
    setPayments([]);
    setPlan(null);
    setError(null);
    setFormError(null);
    if (!open || !admissionId) {
      setLoading(false);
      return;
    }
    void loadLedger();
    setAmount('');
    setPaymentDate(todayLocalIsoDate());
    setMethod('cash');
    setReference('');
    setSubmitting(false);
    // retryNonce intentionally triggers a manual reload; the fetch is
    // stable per admissionId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, admissionId, retryNonce]);

  const totals =
    summary != null
      ? computePaymentTotals(summary.total_fee, summary.total_paid, amount)
      : null;

  async function handleRecord() {
    if (!admissionId || !summary || submitting) return;
    if (!totals?.ok) {
      setFormError(totals?.error ?? 'Enter a valid payment amount');
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      const payload: RecordPaymentInput = {
        amount: amount.trim(),
        payment_date: paymentDate,
        payment_method: method,
        ...(reference.trim() !== ''
          ? { reference_number: reference.trim() }
          : {}),
      };
      const resp = await apiFetch(
        `/api/students/${encodeURIComponent(admissionId)}/payments`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const body = (await resp.json().catch(() => null)) as
        | { payment?: PaymentRow; summary?: StudentFeeSummary; error?: string }
        | null;
      if (!resp.ok || !body?.payment || !body?.summary) {
        throw new Error(body?.error ?? `Could not save (HTTP ${resp.status})`);
      }
      // Refresh from the authoritative response — never recompute
      // balances client-side.
      setSummary(body.summary);
      setPayments((prev) =>
        sortPaymentsDesc([body.payment as PaymentRow, ...prev]),
      );
      toast.success(
        `Payment of ${formatCurrency(body.payment.amount, currency)} recorded`,
      );
      setAmount('');
      setReference('');
      setPaymentDate(todayLocalIsoDate());
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Could not record the payment',
      );
    } finally {
      setSubmitting(false);
    }
  }

  const isFullyPaid = summary != null && summary.outstanding <= 0;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Wallet className="size-4 text-primary" />
            Fees &amp; payments
          </SheetTitle>
          <p className="text-sm text-muted-foreground">
            {admission?.contact?.name ?? 'Student'}
            {admission?.batch?.name ? ` · ${admission.batch.name}` : ''}
          </p>
        </SheetHeader>

        <div className="flex-1 space-y-4">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-5 animate-spin" />
              Loading fee details…
            </div>
          ) : error ? (
            <div className="flex flex-col items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/5 p-3 sm:flex-row sm:items-center">
              <TriangleAlert className="size-5 shrink-0 text-red-500" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-red-600 dark:text-red-400">
                  Could not load fee details
                </p>
                <p className="mt-0.5 break-words text-xs text-muted-foreground">
                  {error}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRetryNonce((nonce) => nonce + 1)}
              >
                <RotateCcw className="size-4" /> Retry
              </Button>
            </div>
          ) : summary ? (
            <>
              {/* SUMMARY — authoritative numbers from the service */}
              <section className="grid grid-cols-3 gap-2">
                <FeeStat
                  label="Total fees"
                  value={formatCurrency(summary.total_fee, currency)}
                />
                <FeeStat
                  label="Paid"
                  value={formatCurrency(summary.total_paid, currency)}
                  className="text-emerald-600 dark:text-emerald-400"
                />
                <FeeStat
                  label="Outstanding"
                  value={formatCurrency(summary.outstanding, currency)}
                  className={
                    summary.outstanding > 0
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-muted-foreground'
                  }
                />
              </section>
              <p className="-mt-2 text-xs text-muted-foreground">
                {summary.payment_count}{' '}
                {summary.payment_count === 1 ? 'payment' : 'payments'} recorded ·{' '}
                {summary.payment_status === 'paid' ? (
                  <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                    <BadgeCheck className="size-3.5" /> Fully paid
                  </span>
                ) : (
                  `${formatAdmissionDate(admission?.admission_date)} admission`
                )}
              </p>

              {/* INSTALLMENT PLAN */}
              {plan && plan.installments.length > 0 ? (
                <section className="rounded-xl border border-border bg-card p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-primary">
                      Installment plan
                    </h3>
                    <span className="text-xs text-muted-foreground">
                      {plan.installments.length}{' '}
                      {plan.installments.length === 1 ? 'installment' : 'installments'}
                    </span>
                  </div>
                  <ul className="space-y-2">
                    {plan.installments.map((installment) => {
                      const displayStatus = getInstallmentDisplayStatus({
                        status: installment.status,
                        due_date: installment.due_date,
                      });
                      const meta = INSTALLMENT_STATUS_META[displayStatus];
                      return (
                        <li
                          key={installment.id}
                          className="rounded-lg border border-border px-3 py-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-medium">
                              Installment {installment.installment_number}
                            </span>
                            <Badge variant="outline" className={meta.badgeClass}>
                              {meta.label}
                            </Badge>
                          </div>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {formatCurrency(installment.amount, currency)} · due{' '}
                            {formatAdmissionDate(installment.due_date)}
                          </p>
                          <p className="mt-0.5 text-xs">
                            Paid {formatCurrency(installment.amount_paid, currency)} · Remaining{' '}
                            {formatCurrency(installment.remaining, currency)}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                  {plan.unallocated_paid > 0 ? (
                    <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
                      Unallocated payments: {formatCurrency(plan.unallocated_paid, currency)} —
                      recorded before the plan and not assigned to any installment.
                    </p>
                  ) : null}
                </section>
              ) : canEdit ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => setCreatePlanOpen(true)}
                >
                  <CalendarDays className="mr-1.5 size-4" />
                  Create installment plan
                </Button>
              ) : null}

              {/* RECORD PAYMENT */}
              {canEdit &&
              !isFullyPaid &&
              summary.admission_status === 'admitted' ? (
                plan && plan.installments.length > 0 ? (
                  <section className="rounded-xl border border-border bg-card p-3">
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-primary">
                      Record a payment
                    </h3>
                    <p className="mb-3 text-xs text-muted-foreground">
                      Payments are allocated across the installment plan — the split is
                      suggested FIFO and fully adjustable before confirming.
                    </p>
                    <Button
                      type="button"
                      className="w-full"
                      onClick={() => setPaymentSheetOpen(true)}
                    >
                      Record installment payment
                    </Button>
                  </section>
                ) : (
                <section className="rounded-xl border border-border bg-card p-3">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-primary">
                    Record a payment
                  </h3>
                  <div className="grid gap-3">
                    <div className="grid grid-cols-2 gap-2">
                      <div className="grid gap-1.5">
                        <Label htmlFor="fees-amount">Amount *</Label>
                        <Input
                          id="fees-amount"
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="any"
                          placeholder={`Max ${summary.outstanding}`}
                          value={amount}
                          disabled={submitting}
                          onChange={(event) => {
                            setAmount(event.target.value);
                            setFormError(null);
                          }}
                          aria-invalid={Boolean(
                            amount && totals && !totals.ok,
                          )}
                        />
                      </div>
                      <div className="grid gap-1.5">
                        <Label htmlFor="fees-date">Payment date</Label>
                        <Input
                          id="fees-date"
                          type="date"
                          value={paymentDate}
                          disabled={submitting}
                          onChange={(event) =>
                            setPaymentDate(event.target.value)
                          }
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="grid gap-1.5">
                        <Label htmlFor="fees-method">Method</Label>
                        <select
                          id="fees-method"
                          className={SELECT_CLASS}
                          value={method}
                          disabled={submitting}
                          onChange={(event) =>
                            setMethod(event.target.value as PaymentMethod)
                          }
                        >
                          {PAYMENT_METHODS_LIST.map((m) => (
                            <option key={m} value={m}>
                              {paymentMethodLabel(m)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="grid gap-1.5">
                        <Label htmlFor="fees-reference">Reference</Label>
                        <Input
                          id="fees-reference"
                          placeholder="UPI ref, receipt no…"
                          maxLength={200}
                          value={reference}
                          disabled={submitting}
                          onChange={(event) => setReference(event.target.value)}
                        />
                      </div>
                    </div>

                    {totals?.ok ? (
                      <p className="rounded-lg bg-primary/10 px-3 py-2 text-xs text-primary">
                        Balance after:{' '}
                        {formatCurrency(totals.balanceAfter, currency)}
                      </p>
                    ) : amount !== '' && totals && !totals.ok ? (
                      <p className="text-xs text-red-400">{totals.error}</p>
                    ) : null}

                    {formError ? (
                      <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                        {formError}
                      </p>
                    ) : null}

                    <Button
                      type="button"
                      onClick={() => void handleRecord()}
                      disabled={submitting || !totals?.ok}
                    >
                      {submitting ? 'Saving…' : 'Record payment'}
                    </Button>
                  </div>
                </section>
                )
              ) : null}

              {!canEdit ? (
                <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  Your role is read-only — ask an admin or agent to record
                  payments.
                </p>
              ) : null}

              {/* PAYMENT HISTORY */}
              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-primary">
                  Payment history
                </h3>
                {payments.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 py-8 text-center">
                    <SearchX className="size-8 text-muted-foreground" />
                    <p className="text-sm font-medium">No payments yet</p>
                    <p className="max-w-[240px] text-xs text-muted-foreground">
                      Recorded receipts will appear here, newest first.
                    </p>
                  </div>
                ) : (
                  <ul className="space-y-2">
                    {sortPaymentsDesc(payments).map((row) => {
                      const rowAllocations = row.allocations ?? [];
                      return (
                        <li
                          key={row.id}
                          className="flex items-start justify-between gap-2 rounded-lg border border-border px-3 py-2"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-medium">
                              {formatCurrency(row.amount, currency)}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {formatAdmissionDate(row.payment_date)}
                              {row.reference_number
                                ? ` · ${row.reference_number}`
                                : ''}
                            </p>
                            {plan && plan.installments.length > 0 ? (
                              rowAllocations.length > 0 ? (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  Allocated:{' '}
                                  {rowAllocations
                                    .map(
                                      (allocation) =>
                                        `#${allocation.installment_number} ${formatCurrency(allocation.amount, currency)}`,
                                    )
                                    .join(', ')}
                                </p>
                              ) : (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  Unallocated / legacy payment
                                </p>
                              )
                            ) : null}
                          </div>
                          <div className="flex shrink-0 flex-col items-end gap-1">
                            <Badge
                              variant="outline"
                              className={paymentMethodBadgeClass(
                                row.payment_method,
                              )}
                            >
                              {paymentMethodLabel(row.payment_method)}
                            </Badge>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs text-muted-foreground"
                              onClick={() => setReceiptPayment(row)}
                            >
                              <Receipt className="mr-1 size-3.5" />
                              Receipt
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </>
          ) : null}
        </div>

        {admission ? (
          <CreateInstallmentPlanSheet
            admissionId={admission.id}
            studentName={admission.contact?.name ?? 'Student'}
            totalFee={Number(admission.total_fee) || 0}
            open={createPlanOpen}
            onOpenChange={setCreatePlanOpen}
            onCreated={() => {
              setCreatePlanOpen(false);
              void loadLedger();
            }}
          />
        ) : null}
        {admission && plan ? (
          <RecordInstallmentPaymentSheet
            admissionId={admission.id}
            studentName={admission.contact?.name ?? 'Student'}
            installments={plan.installments.map((installment) => ({
              id: installment.id,
              installment_number: installment.installment_number,
              amount: installment.amount,
              amount_paid: installment.amount_paid,
              remaining: installment.remaining,
              due_date: installment.due_date,
              status: installment.status,
            }))}
            open={paymentSheetOpen}
            onOpenChange={setPaymentSheetOpen}
            onRecorded={() => {
              setPaymentSheetOpen(false);
              void loadLedger();
            }}
          />
        ) : null}
        <PaymentReceiptDialog
          open={receiptPayment !== null}
          onOpenChange={(next) => {
            if (!next) setReceiptPayment(null);
          }}
          instituteName="Klasify"
          studentName={admission?.contact?.name ?? 'Student'}
          batchName={admission?.batch?.name ?? null}
          admissionCode={receiptPayment ? receiptPayment.id.slice(0, 8).toUpperCase() : null}
          payment={
            receiptPayment
              ? {
                  amount: receiptPayment.amount,
                  payment_date: receiptPayment.payment_date,
                  payment_method: receiptPayment.payment_method,
                  reference_number: receiptPayment.reference_number,
                  notes: receiptPayment.notes,
                }
              : null
          }
          allocations={
            receiptPayment &&
            receiptPayment.allocations &&
            receiptPayment.allocations.length > 0
              ? receiptPayment.allocations.map((allocation) => ({
                  installment_number: allocation.installment_number,
                  amount: allocation.amount,
                }))
              : null
          }
          outstanding={summary?.outstanding ?? null}
        />
      </SheetContent>
    </Sheet>
  );
}