'use client';

// ============================================================
// Batch Operations sheet (Phase 4) — the operational view of a
// single batch: batch metadata plus its enrolled-student roster.
//
// The roster reuses the account-scoped admissions API's existing
// server-side batch filter (GET /api/admissions?batch_id=…) — there
// is no separate enrollment table; a student's batch membership IS
// admission.batch_id (see migration 042). Clicking a student opens
// the canonical StudentDetailSheet so student detail has exactly one
// implementation across the app.
//
// Batch metadata arrives via props from the caller (the batches page
// already loaded it), so opening the sheet costs zero extra fetches
// beyond the roster itself.
// ============================================================

import { useCallback, useEffect, useState } from 'react';
import { UsersRound } from 'lucide-react';
import type { AdmissionDetailRow } from '@/lib/admissions/service';
import { formatAdmissionDate } from '@/lib/admissions/ui';
import { remainingBalance } from '@/lib/admissions/validation';
import { formatCurrency } from '@/lib/currency';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { PaymentStatusBadge } from '@/components/admissions/admission-status-badge';
import { StudentDetailSheet } from '@/components/students/student-detail-sheet';

export interface BatchOperationsInfo {
  id: string;
  name: string;
  status: string | null;
  classTiming: string | null;
  startDate: string | null;
  endDate: string | null;
  mode: string | null;
  capacity: number | null;
  fee: number | null;
}

interface BatchOperationsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  batch: BatchOperationsInfo;
  /** Resolved display names (caller already hydrated them). */
  courseName: string | null;
  examName: string | null;
  defaultCurrency: string;
  /** Threaded into the student detail sheet for write actions. */
  canEdit: boolean;
}

export function BatchOperationsSheet({
  open,
  onOpenChange,
  batch,
  courseName,
  examName,
  defaultCurrency,
  canEdit,
}: BatchOperationsSheetProps) {
  const [students, setStudents] = useState<AdmissionDetailRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  // Roster: the admissions list endpoint's existing server-side
  // batch filter — account scope is enforced there, never here.
  const loadStudents = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const resp = await fetch(
        `/api/admissions?batch_id=${encodeURIComponent(batch.id)}`,
      );
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(body?.error ?? `Could not load students (HTTP ${resp.status})`);
      }
      setStudents((body?.admissions ?? []) as AdmissionDetailRow[]);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : 'Could not load students',
      );
    } finally {
      setLoading(false);
    }
  }, [batch.id]);

  useEffect(() => {
    if (!open) {
      setStudents([]);
      setLoadError(null);
      setDetailOpen(false);
      return;
    }
    void loadStudents();
  }, [open, loadStudents]);

  function handleStudentChanged(updated: AdmissionDetailRow) {
    setStudents((current) =>
      current.map((row) => (row.id === updated.id ? updated : row)),
    );
  }

  function openStudent(id: string) {
    setSelectedStudentId(id);
    setDetailOpen(true);
  }

  const admittedCount = students.filter((s) => s.status === 'admitted').length;
  const seatsLabel =
    batch.capacity != null
      ? `${admittedCount} / ${batch.capacity} seats`
      : `${admittedCount} ${admittedCount === 1 ? 'student' : 'students'}`;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="sm:max-w-md" aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <UsersRound className="size-4 text-primary" />
            {batch.name}
          </SheetTitle>
          <p className="text-sm text-muted-foreground">
            {[examName, courseName].filter(Boolean).join(' · ') ||
              'Batch operations'}
          </p>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-4">
          {/* BATCH INFORMATION */}
          <section className="rounded-xl border border-border bg-card p-3">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-primary">
              Batch information
            </h3>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
              <span className="text-muted-foreground">Status</span>
              <span className="capitalize text-foreground">{batch.status ?? '—'}</span>
              <span className="text-muted-foreground">Timing</span>
              <span className="text-foreground">{batch.classTiming ?? '—'}</span>
              <span className="text-muted-foreground">Dates</span>
              <span className="text-foreground">
                {batch.startDate || batch.endDate
                  ? `${formatAdmissionDate(batch.startDate)} – ${formatAdmissionDate(batch.endDate)}`
                  : '—'}
              </span>
              <span className="text-muted-foreground">Mode</span>
              <span className="capitalize text-foreground">{batch.mode ?? '—'}</span>
              <span className="text-muted-foreground">Fee</span>
              <span className="text-foreground">
                {batch.fee != null ? formatCurrency(Number(batch.fee), defaultCurrency) : '—'}
              </span>
            </div>
          </section>

          {/* STUDENT SUMMARY + ROSTER */}
          <section className="rounded-xl border border-border bg-card p-3">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-primary">
                Students
              </h3>
              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                {seatsLabel}
              </span>
            </div>

            {loading ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : loadError ? (
              <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                {loadError}
              </p>
            ) : students.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                No students admitted to this batch yet. Admissions appear here
                automatically once a deal is converted with this batch.
              </p>
            ) : (
              <ul className="space-y-2">
                {students.map((student) => {
                  const balance = remainingBalance(
                    Number(student.total_fee ?? 0),
                    Number(student.amount_paid ?? 0),
                  );
                  return (
                    <li key={student.id}>
                      <button
                        type="button"
                        onClick={() => openStudent(student.id)}
                        className="w-full rounded-lg border border-border/70 bg-background/40 p-2.5 text-left transition-colors hover:bg-muted/50"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-foreground">
                              {student.contact?.name || 'Unnamed student'}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">
                              {student.contact?.phone ?? ''} · Admitted{' '}
                              {formatAdmissionDate(student.admission_date)}
                            </p>
                          </div>
                          <PaymentStatusBadge
                            paymentStatus={student.payment_status}
                          />
                        </div>
                        <div className="mt-1.5 flex items-center justify-between text-xs">
                          <span
                            className={
                              balance > 0
                                ? 'font-medium text-amber-600 dark:text-amber-400'
                                : 'text-muted-foreground'
                            }
                          >
                            Balance {formatCurrency(balance, defaultCurrency)}
                          </span>
                          <span className="capitalize text-muted-foreground">
                            {student.status}
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </SheetContent>

      {/* Canonical student detail — one implementation app-wide. */}
      <StudentDetailSheet
        open={detailOpen}
        onOpenChange={setDetailOpen}
        admissionId={selectedStudentId}
        canEdit={canEdit}
        defaultCurrency={defaultCurrency}
        onChanged={handleStudentChanged}
      />
    </Sheet>
  );
}
