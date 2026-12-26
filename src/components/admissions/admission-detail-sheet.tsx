'use client';
import { apiFetch } from "@/lib/api-client";

// Admission Detail Sheet — CRM-style right-side sheet for a single
// admission, following DealDetailSheet's conventions.
//
// Loads fresh data via GET /api/admissions/[id] every time it opens
// (never trusts stale list state), then organises:
//   1. STUDENT   — contact name/phone + student profile fields
//   2. ADMISSION — status/date/course/batch/counsellor/notes
//   3. FEES      — total/paid/balance + derived payment status
//   4. PAYMENTS  — the recorded payment fields on the admission row
//                  (amount_paid is cumulative; no payments table exists)
// Footer actions open the edit / record-payment / student-profile
// sheets and offer the one-way admitted → cancelled transition.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  BookOpen,
  CalendarClock,
  GraduationCap,
  IndianRupee,
  Pencil,
  Trash2,
  UserRound,
} from 'lucide-react';
import { toast } from 'sonner';
import type { AdmissionDetailRow } from '@/lib/admissions/service';
import { formatAdmissionDate } from '@/lib/admissions/ui';
import { formatCurrency } from '@/lib/currency';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  AdmissionStatusBadge,
  PaymentStatusBadge,
} from '@/components/admissions/admission-status-badge';
import { EditAdmissionSheet } from '@/components/admissions/edit-admission-sheet';
import { RecordPaymentSheet } from '@/components/admissions/record-payment-sheet';
import { StudentProfileSheet } from '@/components/admissions/student-profile-sheet';

interface AdmissionDetailSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Id of the admission to show; null renders nothing meaningful. */
  admissionId: string | null;
  /** False hides all mutating actions (viewer roles). */
  canEdit: boolean;
  /** Bubbles refreshed rows up so the list stays consistent. */
  onChanged: (admission: AdmissionDetailRow) => void;
}

function DetailRow({
  label,
  value,
}: {
  label: string;
  value?: string | null;
}) {
  if (value == null || value === '') return null;
  return (
    <div className="grid gap-0.5">
      <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </span>
      <span className="break-words text-sm text-foreground">{value}</span>
    </div>
  );
}

function SectionCard({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof UserRound;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-3">
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-primary">
        <Icon className="size-3.5" />
        {title}
      </h3>
      {children}
    </section>
  );
}

export function AdmissionDetailSheet({
  open,
  onOpenChange,
  admissionId,
  canEdit,
  onChanged,
}: AdmissionDetailSheetProps) {
  const [admission, setAdmission] = useState<AdmissionDetailRow | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  // Sub-sheets (edit / payment / profile) — each closes itself after a
  // successful save and reports its fresh row back here.
  const [editOpen, setEditOpen] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const loadAdmission = useCallback(async () => {
    if (!admissionId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const resp = await fetch(`/api/admissions/${admissionId}`);
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(
          body?.error ?? `Could not load the admission (HTTP ${resp.status})`,
        );
      }
      setAdmission(body.admission as AdmissionDetailRow);
    } catch (error) {
      setLoadError(
        error instanceof Error
          ? error.message
          : 'Could not load the admission',
      );
    } finally {
      setLoading(false);
    }
  }, [admissionId]);

  useEffect(() => {
    if (!open) {
      setAdmission(null);
      setLoadError(null);
      setConfirmCancel(false);
      setEditOpen(false);
      setPaymentOpen(false);
      setProfileOpen(false);
      return;
    }
    void loadAdmission();
  }, [open, loadAdmission]);

  function handleChanged(updated: AdmissionDetailRow) {
    setAdmission(updated);
    onChanged(updated);
  }

  async function handleCancelAdmission() {
    if (!admission || cancelling) return;
    setCancelling(true);
    try {
      const resp = await apiFetch(`/api/admissions/${admission.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel' }),
      });
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(body?.error ?? 'Could not cancel the admission');
      }
      toast.success('Admission cancelled');
      setConfirmCancel(false);
      handleChanged(body.admission as AdmissionDetailRow);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Could not cancel the admission',
      );
    } finally {
      setCancelling(false);
    }
  }

  const totalFee = Number(admission?.total_fee ?? 0);
  const amountPaid = Number(admission?.amount_paid ?? 0);
  const balance = Math.max(0, totalFee - amountPaid);
  const paidPct = totalFee > 0 ? Math.min(100, (amountPaid / totalFee) * 100) : 0;
  const isCancelled = admission?.status === 'cancelled';
  const profile = admission?.student_profile ?? null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="sm:max-w-md" aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <GraduationCap className="size-4 text-primary" />
            Admission
          </SheetTitle>
          {admission?.contact ? (
            <p className="text-sm text-muted-foreground">
              {admission.contact.name || admission.contact.phone}
              {/* getAdmission() attaches the source deal outside the
                  declared row shape — read it defensively. */}
              {(() => {
                const deal = (
                  admission as unknown as {
                    deal?: { title?: string | null } | null;
                  }
                ).deal;
                return deal?.title ? ` · ${deal.title}` : '';
              })()}
            </p>
          ) : null}
          {admission ? (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <AdmissionStatusBadge status={admission.status} />
              <PaymentStatusBadge paymentStatus={admission.payment_status} />
            </div>
          ) : null}
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-4">
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : loadError ? (
            <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center">
              <p className="text-sm font-medium text-foreground">
                Could not load this admission
              </p>
              <p className="mt-1 text-xs text-muted-foreground">{loadError}</p>
            </div>
          ) : admission ? (
            <>
              {isCancelled ? (
                <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                  This admission is cancelled — an immutable record. No further
                  edits or payments are possible.
                </p>
              ) : null}

              {/* SECTION 1 — STUDENT */}
              <SectionCard icon={UserRound} title="Student">
                <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                  <DetailRow label="Name" value={admission.contact?.name || null} />
                  <DetailRow label="Phone" value={admission.contact?.phone} />
                  <DetailRow
                    label="Guardian"
                    value={profile ? profile.guardian_name : null}
                  />
                  <DetailRow
                    label="Guardian phone"
                    value={profile ? profile.guardian_phone : null}
                  />
                  <DetailRow
                    label="Education"
                    value={profile ? profile.education : null}
                  />
                  <DetailRow
                    label="Graduation year"
                    value={
                      profile && profile.graduation_year != null
                        ? String(profile.graduation_year)
                        : null
                    }
                  />
                </div>
                {!profile ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    No student profile yet — add guardian &amp; education details
                    from the button below.
                  </p>
                ) : null}
              </SectionCard>

              {/* SECTION 2 — ADMISSION */}
              <SectionCard icon={BookOpen} title="Admission">
                <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                  <DetailRow
                    label="Admission date"
                    value={formatAdmissionDate(admission.admission_date)}
                  />
                  <DetailRow label="Course" value={admission.course?.name ?? null} />
                  <DetailRow
                    label="Batch"
                    value={admission.batch?.name ?? null}
                  />
                  <DetailRow label="Counsellor" value={admission.counsellor_name ?? null} />
                </div>
                {admission.notes ? (
                  <div className="mt-2 rounded-lg border border-border bg-muted/50 p-2.5">
                    <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      Notes
                    </span>
                    <p className="mt-1 whitespace-pre-wrap break-words text-sm text-foreground">
                      {admission.notes}
                    </p>
                  </div>
                ) : null}
              </SectionCard>

              {/* SECTION 3 — FEES */}
              <SectionCard icon={IndianRupee} title="Fees">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg border border-border bg-muted/40 px-2 py-2">
                    <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
                      Total fee
                    </p>
                    <p className="mt-0.5 text-sm font-semibold text-foreground">
                      {formatCurrency(totalFee)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-border bg-muted/40 px-2 py-2">
                    <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
                      Paid
                    </p>
                    <p className="mt-0.5 text-sm font-semibold text-emerald-500 dark:text-emerald-400">
                      {formatCurrency(amountPaid)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-border bg-muted/40 px-2 py-2">
                    <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
                      Balance
                    </p>
                    <p
                      className={`mt-0.5 text-sm font-semibold ${
                        balance > 0
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-muted-foreground'
                      }`}
                    >
                      {formatCurrency(balance)}
                    </p>
                  </div>
                </div>
                {/* Payment progress */}
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary transition-all"
                    style={{ width: `${paidPct}%` }}
                  />
                </div>
                <div className="mt-2 flex items-center justify-between">
                  <PaymentStatusBadge paymentStatus={admission.payment_status} />
                  <span className="text-xs text-muted-foreground">
                    {Math.round(paidPct)}% collected
                  </span>
                </div>
              </SectionCard>

              {/* SECTION 4 — PAYMENTS (recorded fields on the admission row) */}
              <SectionCard icon={CalendarClock} title="Payments">
                {amountPaid > 0 ? (
                  <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                    <DetailRow
                      label="Total received"
                      value={formatCurrency(amountPaid)}
                    />
                    <DetailRow
                      label="Last payment date"
                      value={formatAdmissionDate(admission.payment_date)}
                    />
                    <DetailRow
                      label="Last reference"
                      value={admission.payment_reference}
                    />
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No payments recorded yet.
                  </p>
                )}
                {amountPaid > 0 && !isCancelled && balance > 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    {formatCurrency(balance)} still outstanding.
                  </p>
                ) : null}
              </SectionCard>

              {/* ACTIONS */}
              {canEdit ? (
                <div className="grid gap-2 border-t border-border/50 pt-3">
                  {!isCancelled ? (
                    <>
                      <Button
                        type="button"
                        onClick={() => setPaymentOpen(true)}
                        className="w-full"
                      >
                        <IndianRupee className="mr-2 size-4" />
                        Record payment
                      </Button>
                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          className="border-primary/30 text-primary hover:bg-primary/10"
                          onClick={() => setEditOpen(true)}
                        >
                          <Pencil className="mr-1.5 size-4" />
                          Edit
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setProfileOpen(true)}
                        >
                          <UserRound className="mr-1.5 size-4" />
                          Profile
                        </Button>
                      </div>

                      {confirmCancel ? (
                        <div className="flex items-center justify-between gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs">
                          <span className="text-red-400">
                            Cancel this admission? This cannot be undone.
                          </span>
                          <div className="flex shrink-0 gap-1">
                            <button
                              type="button"
                              onClick={() => setConfirmCancel(false)}
                              disabled={cancelling}
                              className="rounded px-2 py-1 text-muted-foreground hover:bg-muted"
                            >
                              Keep
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleCancelAdmission()}
                              disabled={cancelling}
                              className="rounded bg-red-600 px-2 py-1 font-medium text-white hover:bg-red-700 disabled:opacity-50"
                            >
                              {cancelling ? 'Cancelling…' : 'Cancel admission'}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmCancel(true)}
                          className="flex w-full items-center justify-center gap-1 text-xs text-red-400 hover:text-red-300"
                        >
                          <Trash2 className="size-3" />
                          Cancel admission
                        </button>
                      )}
                    </>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setProfileOpen(true)}
                    >
                      <UserRound className="mr-1.5 size-4" />
                      View student profile
                    </Button>
                  )}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </SheetContent>

      {/* Sub-sheets — mounted outside the popup so they can stack. */}
      {admission ? (
        <>
          <EditAdmissionSheet
            open={editOpen}
            onOpenChange={setEditOpen}
            admission={admission}
            canEdit={canEdit && !isCancelled}
            onSaved={handleChanged}
          />
          <RecordPaymentSheet
            open={paymentOpen}
            onOpenChange={setPaymentOpen}
            admission={admission}
            canEdit={canEdit && !isCancelled}
            onSaved={handleChanged}
          />
          <StudentProfileSheet
            open={profileOpen}
            onOpenChange={setProfileOpen}
            admissionId={admission.id}
            canEdit={canEdit}
            onSaved={(saved) =>
              handleChanged({ ...admission, student_profile: saved })
            }
          />
        </>
      ) : null}
    </Sheet>
  );
}
