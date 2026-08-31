'use client';

// ============================================================
// Unified Student Detail sheet (Phase 4).
//
// One canonical detail experience for an admitted student, composed
// entirely from the existing admissions backend:
//
//   SECTION A — Student information   (contact + student_profile +
//                                      source-deal location)
//   SECTION B — Academic enrollment   (exam/course/batch/date/
//                                      status/counsellor)
//   SECTION C — Fees                  (total/paid/balance/status +
//                                      last payment date/reference)
//   SECTION D — Enrollment record     (created/updated meta — real
//                                      data only; future modules
//                                      such as attendance slot in
//                                      beside it without redesign)
//
// Editing reuses the existing Phase 3 sheets verbatim (profile upsert,
// admission edit, payment recording) — no duplicate implementations.
// Data comes from GET /api/admissions/[id]; the account is derived
// server-side exactly as everywhere else.
// ============================================================

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  BookOpen,
  CalendarClock,
  GraduationCap,
  IndianRupee,
  MessageSquare,
  Pencil,
  UserRound,
} from 'lucide-react';
import type { AdmissionDetailRow } from '@/lib/admissions/service';
import {
  formatAdmissionDate,
} from '@/lib/admissions/ui';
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
import { StudentFeesDrawer } from '@/components/fees/student-fees-drawer';
import { StudentExamHistoryDrawer } from '@/components/exams/student-exam-history-drawer';
import { Student360Overview } from '@/components/students/student-360-overview';
import { StudentAttendanceHistoryDrawer } from '@/components/attendance/student-attendance-history-drawer';
import { StudentCommunicationsDrawer } from '@/components/students/student-communications-drawer';

interface StudentDetailSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The admission that represents this student enrollment. */
  admissionId: string | null;
  /** False hides mutating actions (viewer roles). */
  canEdit: boolean;
  defaultCurrency: string;
  /** Bubbles refreshed rows so callers keep their lists consistent. */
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

export function StudentDetailSheet({
  open,
  onOpenChange,
  admissionId,
  canEdit,
  defaultCurrency,
  onChanged,
}: StudentDetailSheetProps) {
  const [student, setStudent] = useState<AdmissionDetailRow | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Sub-sheets — reused Phase 3 implementations, no duplicates here.
  const [editOpen, setEditOpen] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  // Phase 6: full fees & payments ledger (history + recording).
  const [feesOpen, setFeesOpen] = useState(false);
  // Phase 7: student exam history drawer.
  const [examHistoryOpen, setExamHistoryOpen] = useState(false);
  // Phase 8: attendance history drawer (quick action from the Overview).
  const [attendanceOpen, setAttendanceOpen] = useState(false);
  // Phase 9: student communication hub (WhatsApp history + send).
  const [messagesOpen, setMessagesOpen] = useState(false);
  // Phase 8: toggle between the 360° overview (default) and the
  // legacy sectioned details (A–D), preserving all existing sections.
  const [view, setView] = useState<'overview' | 'details'>('overview');

  const loadStudent = useCallback(async () => {
    if (!admissionId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const resp = await fetch(`/api/admissions/${admissionId}`);
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(
          body?.error ?? `Could not load the student (HTTP ${resp.status})`,
        );
      }
      setStudent(body.admission as AdmissionDetailRow);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : 'Could not load the student',
      );
    } finally {
      setLoading(false);
    }
  }, [admissionId]);

  useEffect(() => {
    if (!open) {
      setStudent(null);
      setLoadError(null);
      setEditOpen(false);
      setPaymentOpen(false);
      setProfileOpen(false);
      setFeesOpen(false);
      setExamHistoryOpen(false);
      setAttendanceOpen(false);
      setMessagesOpen(false);
      setView('overview');
      return;
    }
    void loadStudent();
  }, [open, loadStudent]);

  function handleChanged(updated: AdmissionDetailRow) {
    setStudent(updated);
    onChanged(updated);
  }

  const totalFee = Number(student?.total_fee ?? 0);
  const amountPaid = Number(student?.amount_paid ?? 0);
  const balance = Math.max(0, totalFee - amountPaid);
  const paidPct = totalFee > 0 ? Math.min(100, (amountPaid / totalFee) * 100) : 0;
  const isCancelled = student?.status === 'cancelled';
  const profile = student?.student_profile ?? null;
  const contact = student?.contact ?? null;
  const deal = student?.deal ?? null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="sm:max-w-md" aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <UserRound className="size-4 text-primary" />
            Student
          </SheetTitle>
          {contact ? (
            <p className="text-sm text-muted-foreground">
              {contact.name || contact.phone}
            </p>
          ) : null}
          {student ? (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <AdmissionStatusBadge status={student.status} />
              <PaymentStatusBadge paymentStatus={student.payment_status} />
            </div>
          ) : null}
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-4">
          {/* Phase 8: segmented view toggle — 360° overview (default) vs
              the existing sectioned details. */}
          <div
            role="tablist"
            aria-label="Student views"
            className="grid shrink-0 grid-cols-2 gap-1 rounded-lg bg-muted p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={view === 'overview'}
              onClick={() => setView('overview')}
              className={`rounded-md px-2 py-1.5 text-sm font-medium transition-colors ${
                view === 'overview'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Overview
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'details'}
              onClick={() => setView('details')}
              className={`rounded-md px-2 py-1.5 text-sm font-medium transition-colors ${
                view === 'details'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Details
            </button>
          </div>

          {view === 'overview' ? (
            <Student360Overview
              admissionId={admissionId}
              canEdit={canEdit}
              defaultCurrency={defaultCurrency}
              onOpenAttendance={() => setAttendanceOpen(true)}
              onOpenFees={() => setFeesOpen(true)}
              onOpenExamHistory={() => setExamHistoryOpen(true)}
              onOpenMessages={() => setMessagesOpen(true)}
            />
          ) : (
            <>
            {loading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : loadError ? (
            <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center">
              <p className="text-sm font-medium text-foreground">
                Could not load this student
              </p>
              <p className="mt-1 text-xs text-muted-foreground">{loadError}</p>
            </div>
          ) : student ? (
            <>
              {isCancelled ? (
                <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                  This admission is cancelled — shown for record keeping; fees
                  and edits are closed.
                </p>
              ) : null}

              {/* SECTION A — STUDENT INFORMATION */}
              <SectionCard icon={UserRound} title="Student information">
                <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                  <DetailRow label="Name" value={contact?.name || null} />
                  <DetailRow label="Phone" value={contact?.phone} />
                  <DetailRow label="Email" value={contact?.email ?? null} />
                  <DetailRow
                    label="Location"
                    value={deal?.location ?? null}
                  />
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
                    No guardian/education details yet — add them from the
                    Profile action below.
                  </p>
                ) : null}
              </SectionCard>

              {/* SECTION B — ACADEMIC ENROLLMENT */}
              <SectionCard icon={BookOpen} title="Academic enrollment">
                <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                  <DetailRow label="Exam" value={deal?.exam?.name ?? null} />
                  <DetailRow label="Course" value={student.course?.name ?? null} />
                  <DetailRow label="Batch" value={student.batch?.name ?? null} />
                  <DetailRow
                    label="Admission date"
                    value={formatAdmissionDate(student.admission_date)}
                  />
                  <DetailRow
                    label="Counsellor"
                    value={student.counsellor_name ?? null}
                  />
                </div>
              </SectionCard>

              {/* SECTION C — FEES */}
              <SectionCard icon={IndianRupee} title="Fees">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg border border-border bg-muted/40 px-2 py-2">
                    <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
                      Total fee
                    </p>
                    <p className="mt-0.5 text-sm font-semibold text-foreground">
                      {formatCurrency(totalFee, defaultCurrency)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-border bg-muted/40 px-2 py-2">
                    <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
                      Paid
                    </p>
                    <p className="mt-0.5 text-sm font-semibold text-emerald-500 dark:text-emerald-400">
                      {formatCurrency(amountPaid, defaultCurrency)}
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
                      {formatCurrency(balance, defaultCurrency)}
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
                  <PaymentStatusBadge paymentStatus={student.payment_status} />
                  <span className="text-xs text-muted-foreground">
                    {Math.round(paidPct)}% collected
                  </span>
                </div>
                {/* Phase 6: full ledger — payment history + recording. */}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2 w-full border-primary/30 text-primary hover:bg-primary/10"
                  onClick={() => setFeesOpen(true)}
                >
                  <IndianRupee className="mr-1.5 size-4" />
                  Payments &amp; history
                </Button>
                {amountPaid > 0 ? (
                  <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 border-t border-border/60 pt-2">
                    <DetailRow
                      label="Last payment"
                      value={formatAdmissionDate(student.payment_date)}
                    />
                    <DetailRow
                      label="Reference"
                      value={student.payment_reference}
                    />
                  </div>
                ) : null}
              </SectionCard>

              {/* SECTION D — ENROLLMENT RECORD
                  Real, already-existing data only. Future modules
                  (attendance, fee installments, notifications) mount
                  additional SectionCards here without redesign. */}
              <SectionCard icon={CalendarClock} title="Enrollment record">
                <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                  <DetailRow
                    label="Registered"
                    value={formatAdmissionDate(student.created_at)}
                  />
                  <DetailRow
                    label="Last updated"
                    value={formatAdmissionDate(student.updated_at)}
                  />
                  <DetailRow
                    label="Created by"
                    value={student.created_by_name ?? null}
                  />
                </div>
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
                          Enrollment
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setProfileOpen(true)}
                        >
                          <UserRound className="mr-1.5 size-4" />
                          Profile
                        </Button>
                        {/* Phase 7: exam history (read-only for all roles). */}
                        <Button
                          type="button"
                          variant="outline"
                          className="col-span-2"
                          onClick={() => setExamHistoryOpen(true)}
                        >
                          <GraduationCap className="mr-1.5 size-4" />
                          Exam history
                        </Button>
                        {/* Phase 9: communication hub (history for all
                            editor roles; viewers use the Overview action). */}
                        <Button
                          type="button"
                          variant="outline"
                          className="col-span-2"
                          onClick={() => setMessagesOpen(true)}
                        >
                          <MessageSquare className="mr-1.5 size-4" />
                          Messages
                        </Button>
                      </div>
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
            </>
          )}
        </div>
      </SheetContent>

      {/* Sub-sheets — mounted outside the popup so they can stack. */}
      {student ? (
        <>
          <EditAdmissionSheet
            open={editOpen}
            onOpenChange={setEditOpen}
            admission={student}
            canEdit={canEdit && !isCancelled}
            onSaved={handleChanged}
          />
          <RecordPaymentSheet
            open={paymentOpen}
            onOpenChange={setPaymentOpen}
            admission={student}
            canEdit={canEdit && !isCancelled}
            onSaved={handleChanged}
          />
          <StudentProfileSheet
            open={profileOpen}
            onOpenChange={setProfileOpen}
            admissionId={student.id}
            canEdit={canEdit}
            onSaved={(saved) =>
              handleChanged({ ...student, student_profile: saved })
            }
          />
          <StudentFeesDrawer
            open={feesOpen}
            onOpenChange={setFeesOpen}
            admission={student}
            canEdit={canEdit && !isCancelled}
            defaultCurrency={defaultCurrency}
          />
          <StudentExamHistoryDrawer
            open={examHistoryOpen}
            onOpenChange={setExamHistoryOpen}
            admissionId={student.id}
            studentName={student.contact?.name ?? null}
          />
          <StudentAttendanceHistoryDrawer
            open={attendanceOpen}
            onOpenChange={setAttendanceOpen}
            student={{
              admissionId: student.id,
              displayName: student.contact?.name ?? 'Student',
              subtitle: student.contact?.phone ?? '',
              status: 'present',
              pending: false,
            }}
            batchName={student.batch?.name ?? null}
          />
          <StudentCommunicationsDrawer
            open={messagesOpen}
            onOpenChange={setMessagesOpen}
            admission={student}
            canEdit={canEdit && !isCancelled}
          />
        </>
      ) : null}
    </Sheet>
  );
}
