'use client';

// ============================================================
// Student360Overview — the premium Student 360° dashboard inside
// the StudentDetailSheet.
//
// Loads the single aggregated snapshot from
// GET /api/students/[admissionId]/overview (account-scoped, 404 for
// foreign/unknown) and renders the operational command center.
// Loading uses skeletons; errors offer Retry; a request ref guards
// against stale responses when the selected student changes fast.
// ============================================================

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  CalendarDays,
  GraduationCap,
  IndianRupee,
  ListChecks,
  MessageSquare,
  RotateCcw,
  TriangleAlert,
} from 'lucide-react';
import Link from 'next/link';
import type { StudentOverview } from '@/lib/students/overview';
import type { StudentActivityItem } from '@/lib/students/ui';
import type { FollowUpQueueEntry } from '@/lib/smart-followups/service';
import {
  formatTime,
  scheduleStatusBadgeClass,
  scheduleStatusLabel,
  shortDateLabel,
} from '@/lib/schedule/ui';
import {
  followUpStatusBadgeClass,
  followUpStatusLabel,
  triggerLabel,
} from '@/lib/smart-followups/ui';
import { formatCurrency } from '@/lib/currency';
import { formatAdmissionDate } from '@/lib/admissions/ui';
import { getNextDueInstallment } from '@/lib/fees/installments-ui';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PaymentStatusBadge } from '@/components/admissions/admission-status-badge';

export interface Student360OverviewProps {
  admissionId: string | null;
  /** False hides mutating actions (viewer roles). */
  canEdit: boolean;
  defaultCurrency: string;
  /** Opens the existing drawers from the parent detail sheet. */
  onOpenAttendance: () => void;
  onOpenFees: () => void;
  onOpenExamHistory: () => void;
  /** Phase 9: opens the student communication hub drawer. */
  onOpenMessages: () => void;
}

export function Student360Overview({
  admissionId,
  canEdit,
  defaultCurrency,
  onOpenAttendance,
  onOpenFees,
  onOpenExamHistory,
  onOpenMessages,
}: Student360OverviewProps) {
  const [overview, setOverview] = useState<StudentOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const requestRef = useRef(0);
  const feePlanRequestRef = useRef(0);
  const [feePlan, setFeePlan] = useState<{
    installmentCount: number;
    nextDue: { installment_number: number; amount: number; due_date: string } | null;
    unallocatedPaid: number;
  } | null>(null);

  useEffect(() => {
    setOverview(null);
    setError(null);
    if (!admissionId) {
      setLoading(false);
      return;
    }
    const requestId = ++requestRef.current;
    setLoading(true);
    (async () => {
      try {
        const resp = await fetch(
          `/api/students/${encodeURIComponent(admissionId)}/overview`,
        );
        const body = (await resp.json().catch(() => null)) as
          | { overview?: StudentOverview; error?: string }
          | null;
        if (requestRef.current !== requestId) return;
        if (!resp.ok) {
          throw new Error(body?.error ?? `Could not load (HTTP ${resp.status})`);
        }
        setOverview(body?.overview ?? null);
      } catch (err) {
        if (requestRef.current !== requestId) return;
        setError(
          err instanceof Error ? err.message : 'Could not load the overview',
        );
      } finally {
        if (requestRef.current === requestId) setLoading(false);
      }
    })();
  }, [admissionId, retryNonce]);

  // Phase 2A: installment plan summary for the fee card. Client-side fetch of
  // the existing account-scoped API; failures degrade to "no plan info" and
  // never affect the overview snapshot itself.
  useEffect(() => {
    setFeePlan(null);
    if (!admissionId) return;
    const requestId = ++feePlanRequestRef.current;
    (async () => {
      try {
        const resp = await fetch(
          `/api/students/${encodeURIComponent(admissionId)}/installments`,
        );
        const body = (await resp.json().catch(() => null)) as
          | {
              plan?: {
                installments: {
                  status: string;
                  due_date: string;
                  remaining: number;
                  installment_number: number;
                }[];
                unallocated_paid: number;
              };
              error?: string;
            }
          | null;
        if (feePlanRequestRef.current !== requestId) return;
        const installments = body?.plan?.installments;
        if (!resp.ok || !installments || installments.length === 0) {
          setFeePlan(null);
          return;
        }
        const nextDue = getNextDueInstallment(installments);
        setFeePlan({
          installmentCount: installments.length,
          nextDue: nextDue
            ? {
                installment_number: nextDue.installment_number,
                amount: nextDue.remaining,
                due_date: nextDue.due_date,
              }
            : null,
          unallocatedPaid: body?.plan?.unallocated_paid ?? 0,
        });
      } catch {
        if (feePlanRequestRef.current !== requestId) return;
        setFeePlan(null);
      }
    })();
  }, [admissionId, retryNonce]);

  if (loading) return <OverviewSkeleton />;

  if (error) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/5 p-3 sm:flex-row sm:items-center">
        <TriangleAlert className="size-5 shrink-0 text-red-500" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-red-600 dark:text-red-400">
            Could not load the student overview
          </p>
          <p className="mt-0.5 break-words text-xs text-muted-foreground">{error}</p>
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
    );
  }

  if (!overview) {
    return (
      <div className="flex flex-col items-center gap-2 py-12 text-center">
        <GraduationCap className="size-8 text-muted-foreground" />
        <p className="text-sm font-medium">No overview available</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <IdentityHeader overview={overview} />
      <MetricRow overview={overview} currency={defaultCurrency} feePlan={feePlan}/>
      {overview.attention.length > 0 ? (
        <AttentionPanel items={overview.attention} />
      ) : null}
      {/* Phase 10: compact automation follow-up summary — read-only
          feed; creation/evaluation happens on write paths only. */}
      <FollowUpsPanel admissionId={admissionId} />
      <ActivityTimeline items={overview.recentActivity} currency={defaultCurrency} />
      <AcademicContext overview={overview} currency={defaultCurrency} />
      <UpcomingClassesPanel classes={overview.upcomingClasses} />
      <QuickActions
        canEdit={canEdit}
        onOpenAttendance={onOpenAttendance}
        onOpenFees={onOpenFees}
        onOpenExamHistory={onOpenExamHistory}
        onOpenMessages={onOpenMessages}
      />
    </div>
  );
}

// ------------------------------------------------------------
// Smart follow-ups (Phase 10) — compact operational summary
// ------------------------------------------------------------

/**
 * Latest few follow-ups for this student (any status) with a link to
 * the full queue. Deliberately quiet: a failed or empty fetch renders
 * nothing rather than competing with the command-center metrics —
 * this is a summary, not a second task manager.
 */
function FollowUpsPanel({ admissionId }: { admissionId: string | null }) {
  // Loaded entries are keyed by the admission they belong to, so a
  // switch to another student shows nothing until its own fetch lands
  // (same behaviour as the previous reset-on-change, without a
  // cascading setState-in-effect render).
  const [loaded, setLoaded] = useState<{
    admissionId: string | null;
    entries: FollowUpQueueEntry[];
  }>({ admissionId: null, entries: [] });
  const requestRef = useRef(0);

  useEffect(() => {
    if (!admissionId) return;
    const requestId = ++requestRef.current;
    (async () => {
      try {
        const resp = await fetch(
          `/api/students/${encodeURIComponent(admissionId)}/follow-up-queue`,
        );
        const body = (await resp.json().catch(() => null)) as
          | { followUps?: FollowUpQueueEntry[] }
          | null;
        if (requestRef.current !== requestId || !resp.ok) return;
        setLoaded({ admissionId, entries: (body?.followUps ?? []).slice(0, 4) });
      } catch {
        // Quiet by design — a failed fetch renders nothing (see below).
      }
    })();
  }, [admissionId]);

  const entries = loaded.admissionId === admissionId ? loaded.entries : [];

  if (entries.length === 0) return null;

  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <ListChecks className="size-4 text-primary" />
          Follow-ups
        </h3>
        <Link
          href="/follow-up-queue"
          className="text-xs font-medium text-primary hover:underline"
        >
          View all
        </Link>
      </div>
      <ul className="flex flex-col gap-1.5">
        {entries.map((entry) => (
          <li key={entry.id} className="flex items-center justify-between gap-2">
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {entry.title || triggerLabel(entry.trigger_type)}
            </span>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {new Intl.DateTimeFormat('en-IN', {
                timeZone: 'Asia/Kolkata',
                dateStyle: 'medium',
              }).format(new Date(entry.created_at))}
            </span>
            <Badge
              variant="outline"
              className={`shrink-0 ${followUpStatusBadgeClass(entry.status)}`}
            >
              {followUpStatusLabel(entry.status)}
            </Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}
// ------------------------------------------------------------
// Identity header
// ------------------------------------------------------------

function initialsOf(name: string | null): string {
  if (!name) return 'S';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? 'S';
  const last = parts[1]?.[0] ?? '';
  return (first + last).toUpperCase().slice(0, 2);
}

function IdentityHeader({ overview }: { overview: StudentOverview }) {
  const s = overview.student;
  return (
    <div className="flex items-start gap-3 rounded-xl border border-border bg-card p-3">
      <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary">
        {initialsOf(s.name)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="truncate font-semibold text-foreground">
            {s.name ?? 'Unnamed student'}
          </p>
          <Badge variant="outline" className="shrink-0 capitalize">
            {s.status}
          </Badge>
        </div>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {overview.academic.courseName ?? 'No course'}
          {overview.academic.batchName ? ` · ${overview.academic.batchName}` : ''}
        </p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {s.phone ?? (s.email ?? '')}
          {s.admissionDate
            ? ` · Admitted ${formatAdmissionDate(s.admissionDate)}`
            : ''}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <PaymentStatusBadge paymentStatus={overview.fees.paymentStatus} />
          <span className="text-[11px] text-muted-foreground">
            {overview.fees.paymentCount}{' '}
            {overview.fees.paymentCount === 1 ? 'payment' : 'payments'}
          </span>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------
// KPI metric row
// ------------------------------------------------------------

function MetricRow({
  overview,
  currency,
  feePlan,
}: {
  overview: StudentOverview;
  currency: string;
  feePlan: {
    installmentCount: number;
    nextDue: { installment_number: number; amount: number; due_date: string } | null;
    unallocatedPaid: number;
  } | null;
}) {
  const a = overview.attendance;
  const f = overview.fees;
  const e = overview.exams;

  return (
    <div className="grid grid-cols-3 gap-2">
      <MetricCard
        icon={<CalendarDays className="size-3.5 text-sky-500" />}
        title="Attendance"
        context={
          a.percentage === null
            ? 'No attendance yet'
            : a.percentage < 75
              ? 'Below 75%'
              : 'On track'
        }
      >
        <p className="text-xl font-semibold leading-none">
          {a.percentage === null ? '—' : `${a.percentage}%`}
        </p>
        <p className="mt-1 text-[11px] text-muted-foreground">
          {a.present}P · {a.absent}A · {a.late}L
        </p>
        {a.latestClass ? (
          <p className="mt-1 truncate text-[11px] text-muted-foreground">
            Latest:{' '}
            {a.latestClass.status === 'pending'
              ? '⏳ Awaiting confirmation'
              : a.latestClass.status === 'present'
                ? '✓ Present'
                : a.latestClass.status === 'late'
                  ? '⏰ Late'
                  : '✕ Absent'}
          </p>
        ) : null}
      </MetricCard>

      <MetricCard
        icon={<IndianRupee className="size-3.5 text-emerald-500" />}
        title="Fees"
        context={
          feePlan
            ? `${feePlan.installmentCount} installments`
            : f.outstanding > 0
              ? 'Outstanding'
              : 'Settled'
        }
      >
        <p
          className={`text-xl font-semibold leading-none ${
            f.outstanding > 0
              ? 'text-amber-600 dark:text-amber-400'
              : 'text-foreground'
          }`}
        >
          {formatCurrency(f.outstanding, currency)}
        </p>
        <p className="mt-1 text-[11px] text-muted-foreground">
          {formatCurrency(f.totalPaid, currency)} paid
        </p>
        {feePlan?.nextDue ? (
          <p className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
            Next: {formatCurrency(feePlan.nextDue.amount, currency)} due{' '}
            {formatAdmissionDate(feePlan.nextDue.due_date)}
          </p>
        ) : null}
        {feePlan && feePlan.unallocatedPaid > 0 ? (
          <p className="mt-1 text-[11px] text-muted-foreground">
            + {formatCurrency(feePlan.unallocatedPaid, currency)} unallocated
          </p>
        ) : null}
      </MetricCard>

      <MetricCard
        icon={<GraduationCap className="size-3.5 text-violet-500" />}
        title="Exams"
        context={
          e.examsTaken === 0
            ? 'No exams yet'
            : e.averagePercentage === null
              ? 'No scores'
              : 'Average'
        }
      >
        <p className="text-xl font-semibold leading-none">
          {e.averagePercentage === null ? '—' : `${e.averagePercentage}%`}
        </p>
        <p className="mt-1 text-[11px] text-muted-foreground">
          {e.examsTaken} taken
        </p>
      </MetricCard>
    </div>
  );
}

function MetricCard({
  icon,
  title,
  context,
  children,
}: {
  icon: ReactNode;
  title: string;
  context: string;
  children: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border bg-card p-2.5">
      <div className="mb-1.5 flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        {icon}
        <span className="truncate">{title}</span>
      </div>
      {children}
      <p className="mt-1.5 truncate text-[11px] text-muted-foreground">{context}</p>
    </div>
  );
}
// ------------------------------------------------------------
// Attention panel
// ------------------------------------------------------------

function AttentionPanel({ items }: { items: StudentOverview['attention'] }) {
  return (
    <section className="rounded-xl border border-border bg-card p-3">
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-primary">
        <TriangleAlert className="size-3.5" />
        Needs attention
      </h3>
      <ul className="space-y-1.5">
        {items.map((item) => (
          <li
            key={item.kind}
            className="flex items-start gap-2 rounded-lg border border-border px-2.5 py-2"
          >
            <span
              className={`mt-1 size-1.5 shrink-0 rounded-full ${
                item.severity === 'high'
                  ? 'bg-red-500'
                  : item.severity === 'medium'
                    ? 'bg-amber-500'
                    : 'bg-sky-500'
              }`}
            />
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{item.title}</p>
              <p className="text-xs text-muted-foreground">{item.description}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------
// Activity timeline
// ------------------------------------------------------------

function ActivityTimeline({
  items,
}: {
  items: StudentActivityItem[];
  currency: string;
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-3">
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-primary">
        <CalendarDays className="size-3.5" />
        Recent activity
      </h3>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">No recent activity.</p>
      ) : (
        <ol className="space-y-2">
          {items.map((item) => (
            <ActivityRow key={item.id} item={item} />
          ))}
        </ol>
      )}
    </section>
  );
}

const ACTIVITY_DOT: Record<StudentActivityItem['type'], string> = {
  admission: 'bg-emerald-500',
  attendance: 'bg-sky-500',
  payment: 'bg-emerald-500',
  exam: 'bg-violet-500',
};

function ActivityRow({ item }: { item: StudentActivityItem }) {
  return (
    <li className="relative pl-4">
      <span className="absolute left-0 top-1.5 h-full w-px bg-border" aria-hidden />
      <span
        className={`absolute left-0 top-1.5 size-2 -translate-x-1/2 rounded-full ${ACTIVITY_DOT[item.type]}`}
        aria-hidden
      />
      <div className="flex items-start justify-between gap-2">
<div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{item.title}</p>
          {item.description ? (
            <p className="truncate text-xs text-muted-foreground">
              {item.description}
            </p>
          ) : null}
        </div>
        <time className="shrink-0 text-[11px] text-muted-foreground">
          {shortDate(item.occurredAt)}
        </time>
      </div>
    </li>
  );
}

function shortDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
// ------------------------------------------------------------
// Academic context
// ------------------------------------------------------------

function AcademicContext({
  overview,
  currency,
}: {
  overview: StudentOverview;
  currency: string;
}) {
  const a = overview.academic;
  const f = overview.fees;
  const e = overview.exams;
  return (
    <section className="rounded-xl border border-border bg-card p-3">
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-primary">
        <GraduationCap className="size-3.5" />
        Academic summary
      </h3>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
        <SummaryItem label="Exam" value={a.examName} />
        <SummaryItem label="Course" value={a.courseName} />
        <SummaryItem label="Batch" value={a.batchName} />
        <SummaryItem label="Counsellor" value={a.counsellorName} />
        <SummaryItem label="Total fee" value={formatCurrency(f.totalFee, currency)} />
        <SummaryItem
          label="Best exam"
          value={e.best ? `${e.best.percentage}% · ${e.best.examName}` : null}
        />
      </dl>
    </section>
  );
}

function SummaryItem({
  label,
  value,
}: {
  label: string;
  value?: string | null;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] uppercase tracking-wider text-muted-foreground">
        {label}
      </dt>
      <dd className="mt-0.5 truncate text-sm text-foreground">
        {value ?? '—'}
      </dd>
    </div>
  );
}

// ------------------------------------------------------------
// Upcoming classes (Phase 14)
// ------------------------------------------------------------

/**
 * Lightweight "next classes" context for the student's batch.
 * Purely informational — an empty list renders nothing so the
 * panel never displaces the established summary sections.
 */
function UpcomingClassesPanel({
  classes,
}: {
  classes: StudentOverview['upcomingClasses'];
}) {
  if (classes.length === 0) return null;
  return (
    <section className="rounded-xl border border-border bg-card p-3">
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-primary">
        <CalendarDays className="size-3.5" />
        Upcoming classes
      </h3>
      <ul className="flex flex-col gap-1.5">
        {classes.map((cls) => (
          <li
            key={cls.id}
            className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5"
          >
            <div className="min-w-0">
              <p className="truncate text-sm text-foreground">
                {cls.title || cls.subject || cls.topic || 'Class'}
              </p>
              <p className="text-xs text-muted-foreground">
                {shortDateLabel(cls.class_date)} · {formatTime(cls.start_time)}
              </p>
            </div>
            <Badge
              variant="outline"
              className={`shrink-0 ${scheduleStatusBadgeClass(cls.status)}`}
            >
              {scheduleStatusLabel(cls.status)}
            </Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------
// Quick actions
// ------------------------------------------------------------

function QuickActions({
  canEdit,
  onOpenAttendance,
  onOpenFees,
  onOpenExamHistory,
  onOpenMessages,
}: {
  canEdit: boolean;
  onOpenAttendance: () => void;
  onOpenFees: () => void;
  onOpenExamHistory: () => void;
  onOpenMessages: () => void;
}) {
  return (
    <section className="grid grid-cols-1 gap-2 border-t border-border/50 pt-3">
      <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        Quick actions
      </p>
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onOpenAttendance}>
          <CalendarDays className="mr-1.5 size-4" />
          Attendance
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onOpenFees}>
          <IndianRupee className="mr-1.5 size-4" />
          Payments
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onOpenMessages}>
          <MessageSquare className="mr-1.5 size-4" />
          Messages
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onOpenExamHistory}>
          <GraduationCap className="mr-1.5 size-4" />
          Exams
        </Button>
      </div>
      {!canEdit ? (
        <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Your role is read-only — some actions are hidden.
        </p>
      ) : null}
    </section>
  );
}

// ------------------------------------------------------------
// Loading skeleton
// ------------------------------------------------------------

function SkeletonLine({ className = '' }: { className?: string }) {
  return <div className={`h-3 animate-pulse rounded-full bg-muted ${className}`} />;
}

function OverviewSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      <div className="flex items-start gap-3 rounded-xl border border-border bg-card p-3">
        <div className="size-10 animate-pulse rounded-full bg-muted" />
        <div className="flex-1 space-y-2">
          <SkeletonLine className="w-2/3" />
          <SkeletonLine className="w-1/2" />
          <SkeletonLine className="w-1/3" />
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-xl border border-border bg-card p-2.5">
            <SkeletonLine className="w-3/4" />
            <SkeletonLine className="mt-2 w-1/2" />
            <SkeletonLine className="mt-2 w-2/3" />
          </div>
        ))}
      </div>
      <div className="rounded-xl border border-border bg-card p-3">
        <SkeletonLine className="w-1/3" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="mt-3 space-y-1.5">
            <SkeletonLine className="w-2/3" />
            <SkeletonLine className="w-1/2" />
          </div>
        ))}
      </div>
    </div>
  );
}