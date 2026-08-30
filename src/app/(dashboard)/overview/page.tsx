'use client'

// ============================================================
// Institute Overview (/overview) — Phase 11 operations dashboard.
//
// The coaching-institute command centre: ONE account-scoped API call
// (GET /api/intelligence/overview) feeds every block, so the page
// never fans out and all numbers share a single snapshot instant.
//
//   SEE        → KPI row + charts
//   UNDERSTAND → Attention Center (deterministic rules)
//   ACT        → every tile links into the EXISTING workflow
//
// Time-scope labelling is deliberate: current-state metrics say so,
// period metrics name the selected window. Loading renders section
// skeletons (no full-page spinner); errors offer a retry; a brand-new
// institute gets an onboarding empty state; any single dead domain
// degrades its own card only.
// ============================================================

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import type { ComponentType } from 'react'
import {
  ArrowUpRight,
  CalendarCheck,
  CalendarRange,
  CircleDollarSign,
  ClipboardList,
  GraduationCap,
  ListChecks,
  Receipt,
  RotateCcw,
  SearchX,
  TriangleAlert,
  UserRound,
  Users,
} from 'lucide-react'

import type {
  AttentionStudentItem,
  InstituteOverview,
} from '@/lib/intelligence/types'
import { RANGE_KEYS_LIST, type RangeKey } from '@/lib/intelligence/validation'
import { formatCurrency } from '@/lib/currency'
import { useAuth } from '@/hooks/use-auth'
import { cn } from '@/lib/utils'
import {
  KpiCard,
  SectionPanel,
  KpiCardSkeleton,
  type KpiTone,
} from '@/components/intelligence/kpi-card'
import {
  AttentionCenter,
  AttentionCenterSkeleton,
} from '@/components/intelligence/attention-center'
import {
  AttendanceTrendCard,
  ChartSkeleton,
  CollectionsCard,
} from '@/components/intelligence/charts'

const RANGE_TABS: readonly RangeKey[] = RANGE_KEYS_LIST

function rangeTabLabel(range: RangeKey): string {
  return range.replace('d', '')
}

function shortDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  })
}

const ISSUE_LABEL: Record<AttentionStudentItem['issue'], string> = {
  low_attendance: 'Low attendance',
  fee_outstanding: 'Fee due',
}

const SEVERITY_CHIP_CLASS = {
  high: 'border-red-500/30 bg-red-500/10 text-red-400',
  medium: 'border-amber-500/30 bg-amber-500/10 text-amber-400',
  low: 'border-sky-500/30 bg-sky-500/10 text-sky-400',
} as const

const ACTIVITY_ICON: Record<
  InstituteOverview['activity'][number]['kind'],
  ComponentType<{ className?: string }>
> = {
  admission: UserRound,
  payment: Receipt,
  exam: ClipboardList,
  followup: ListChecks,
}

export default function OverviewPage() {
  const { defaultCurrency } = useAuth()
  const [range, setRange] = useState<RangeKey>('30d')
  const [snapshot, setSnapshot] = useState<InstituteOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  // Both entry points (range switch and refresh) transition the page
  // back into the loading/error-cleared state BEFORE the effect's
  // dependency change schedules the fetch — keeping synchronous
  // setState out of the effect body (react-hooks/set-state-in-effect).
  const load = useCallback(() => {
    setError(null)
    setLoading(true)
    setReloadTick((t) => t + 1)
  }, [])

  const changeRange = useCallback((next: RangeKey) => {
    setError(null)
    setLoading(true)
    setRange(next)
  }, [])

  useEffect(() => {
    const controller = new AbortController()

    fetch(`/api/intelligence/overview?range=${encodeURIComponent(range)}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as
            | { error?: string }
            | null
          throw new Error(body?.error ?? `Request failed (${res.status})`)
        }
        return res.json() as Promise<{ overview: InstituteOverview }>
      })
      .then((json) => setSnapshot(json.overview))
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') return
        setError(
          err instanceof Error ? err.message : 'Could not load the overview',
        )
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })

    return () => controller.abort()
  }, [range, reloadTick])

  // ------------------------------------------------------------
  // Derived display values
  // ------------------------------------------------------------
  const money = useCallback(
    (value: number) => formatCurrency(value, defaultCurrency),
    [defaultCurrency],
  )

  const attendancePct = snapshot?.attendance.percentage ?? null
  const attendanceTone: KpiTone =
    attendancePct === null
      ? 'neutral'
      : attendancePct >= 75
        ? 'good'
        : attendancePct >= 60
          ? 'warn'
          : 'bad'

  const feeIssueSeverity = snapshot?.attention.find(
    (i) => i.key === 'fee_outstanding',
  )?.severity

  const followUpTone: KpiTone =
    snapshot == null || snapshot.followUps.pending === 0
      ? 'good'
      : snapshot.followUps.overdue > 0
        ? 'bad'
        : 'warn'

  const isEmptyInstitute =
    !loading &&
    error === null &&
    snapshot !== null &&
    snapshot.students.active === 0 &&
    snapshot.students.newInRange === 0

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4 p-4 sm:p-6">
      {/* ---------------------------------------------------- */}
      {/* Header                                               */}
      {/* ---------------------------------------------------- */}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground">
            Institute Overview
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {snapshot !== null && !loading
              ? `${snapshot.period.label} · snapshot ${new Date(
                  snapshot.generatedAt,
                ).toLocaleTimeString(undefined, {
                  hour: '2-digit',
                  minute: '2-digit',
                })}`
              : 'Operational health across students, fees, attendance and exams'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-muted/60 p-1" role="tablist" aria-label="Date range">
            {RANGE_TABS.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => changeRange(r)}
                aria-pressed={range === r}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  range === r
                    ? 'bg-secondary text-secondary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {rangeTabLabel(r)}d
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="inline-flex size-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
            aria-label="Refresh overview"
          >
            <RotateCcw className={cn('size-3.5', loading && 'animate-spin')} />
          </button>
        </div>
      </header>

      {/* ---------------------------------------------------- */}
      {/* Error state                                          */}
      {/* ---------------------------------------------------- */}
      {error !== null && (
        <section className="flex flex-col items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/5 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-red-400" />
            <div>
              <p className="text-sm font-semibold text-foreground">
                Couldn&apos;t load your institute overview
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={load}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            <RotateCcw className="size-3.5" />
            Retry
          </button>
        </section>
      )}

      {/* ---------------------------------------------------- */}
      {/* Empty institute                                      */}
      {/* ---------------------------------------------------- */}
      {isEmptyInstitute && (
        <section className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border bg-card px-6 py-10 text-center">
          <div className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            <GraduationCap className="size-6" />
          </div>
          <div>
            <p className="text-base font-semibold text-foreground">
              No student activity yet
            </p>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              Convert your first enquiry into an admission and this command
              centre fills up with live attendance, fee and exam intelligence.
            </p>
          </div>
          <Link
            href="/admissions"
            className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            Go to Admissions
            <ArrowUpRight className="size-4" />
          </Link>
        </section>
      )}

      {/* ---------------------------------------------------- */}
      {/* KPI row                                              */}
      {/* ---------------------------------------------------- */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {loading || snapshot === null ? (
          Array.from({ length: 6 }).map((_, i) => <KpiCardSkeleton key={i} />)
        ) : (
          <>
            <KpiCard
              label="Active Students"
              value={snapshot.students.active.toLocaleString()}
              icon={Users}
              tone={snapshot.students.active > 0 ? 'good' : 'neutral'}
              subtitle={`+${snapshot.students.newInRange} new in period · ${snapshot.students.cancelled} cancelled`}
              href="/students"
            />
            <KpiCard
              label="Attendance Health"
              value={attendancePct === null ? '—' : `${attendancePct}%`}
              icon={CalendarCheck}
              tone={attendanceTone}
              subtitle={`${snapshot.attendance.present} present · ${snapshot.attendance.late} late · ${snapshot.attendance.absent} absent`}
              href="/attendance"
            />
            <KpiCard
              label="Fees Collected"
              value={money(snapshot.fees.collectedInRange)}
              icon={CircleDollarSign}
              tone={snapshot.fees.collectedInRange > 0 ? 'good' : 'neutral'}
              subtitle={
                snapshot.fees.collectionRate === null
                  ? 'No fees configured yet'
                  : `${snapshot.fees.collectionRate}% of ${money(snapshot.fees.expectedTotal)} overall`
              }
              href="/students"
            />
            <KpiCard
              label="Outstanding Fees"
              value={money(snapshot.fees.outstanding)}
              icon={Receipt}
              tone={
                feeIssueSeverity === 'high'
                  ? 'bad'
                  : feeIssueSeverity === 'medium'
                    ? 'warn'
                    : 'good'
              }
              subtitle={
                snapshot.fees.outstandingStudents.length > 0
                  ? `${snapshot.fees.outstandingStudents.length}+ student${
                      snapshot.fees.outstandingStudents.length === 1 ? '' : 's'
                    } carrying a balance`
                  : 'Every balance is settled'
              }
              href="/students"
            />
            {/* Phase 14: today's-schedule operational awareness — opens
                the Schedule command centre. */}
            <KpiCard
              label="Today's Classes"
              value={snapshot.todaySchedule.total.toLocaleString()}
              icon={CalendarRange}
              tone={snapshot.todaySchedule.total > 0 ? 'good' : 'neutral'}
              subtitle={`${snapshot.todaySchedule.scheduled} scheduled · ${snapshot.todaySchedule.completed} done · ${snapshot.todaySchedule.cancelled} cancelled`}
              href="/schedule"
            />
            <KpiCard
              label="Avg Exam Score"
              value={
                snapshot.exams.averagePercentage === null
                  ? '—'
                  : `${snapshot.exams.averagePercentage}%`
              }
              icon={GraduationCap}
              tone="neutral"
              subtitle={
                snapshot.exams.conducted > 0
                  ? `${snapshot.exams.conducted} exam${
                      snapshot.exams.conducted === 1 ? '' : 's'
                    } · ${snapshot.exams.resultsRecorded} results · ${snapshot.exams.absentCount} absent`
                  : 'No exams conducted in period'
              }
              href="/exams"
            />
            <KpiCard
              label="Pending Follow-ups"
              value={snapshot.followUps.pending.toLocaleString()}
              icon={ListChecks}
              tone={followUpTone}
              subtitle={
                snapshot.followUps.pending === 0
                  ? `${snapshot.followUps.completedInRange} completed in period`
                  : `${snapshot.followUps.overdue} overdue · ${snapshot.followUps.failedSends} failed send${
                      snapshot.followUps.failedSends === 1 ? '' : 's'
                    }`
              }
              href="/follow-up-queue"
            />
          </>
        )}
      </div>

      {/* ---------------------------------------------------- */}
      {/* Attention Center                                     */}
      {/* ---------------------------------------------------- */}
      {loading || snapshot === null ? (
        <AttentionCenterSkeleton />
      ) : (
        <AttentionCenter issues={snapshot.attention} />
      )}

      {/* ---------------------------------------------------- */}
      {/* Charts row                                           */}
      {/* ---------------------------------------------------- */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <div className="lg:col-span-3">
          {loading || snapshot === null ? (
            <ChartSkeleton />
          ) : (
            <AttendanceTrendCard daily={snapshot.attendance.daily} />
          )}
        </div>
        <div className="lg:col-span-2">
          {loading || snapshot === null ? (
            <ChartSkeleton />
          ) : (
            <CollectionsCard
              daily={snapshot.fees.daily}
              currency={defaultCurrency}
              totalInRange={snapshot.fees.collectedInRange}
            />
          )}
        </div>
      </div>

      {/* ---------------------------------------------------- */}
      {/* Students needing attention + operational lists       */}
      {/* ---------------------------------------------------- */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <AttentionStudentsPanel students={snapshot?.attentionStudents ?? null} />
        </div>
        <div className="flex flex-col gap-4 lg:col-span-2">
          <RecentExamsPanel exams={snapshot?.exams.recent ?? null} />
          <RecentPaymentsPanel
            payments={snapshot?.fees.recentPayments ?? null}
            money={money}
          />
        </div>
      </div>

      {/* ---------------------------------------------------- */}
      {/* Activity feed                                        */}
      {/* ---------------------------------------------------- */}
      <ActivityFeedPanel activity={snapshot?.activity ?? null} />
    </div>
  )
}

// --------------------------------------------------------------
// Bottom-section panels (all skeleton-first, empty-state aware)
// --------------------------------------------------------------

function AttentionStudentsPanel({
  students,
}: {
  students: AttentionStudentItem[] | null
}) {
  return (
    <SectionPanel
      title="Students needing attention"
      description="Fee risk first, then the worst attendance — click through to act."
    >
      {students === null ? (
        <div className="space-y-3 px-4 py-4 sm:px-5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-8 w-full animate-pulse rounded-md bg-muted" />
          ))}
        </div>
      ) : students.length === 0 ? (
        <EmptyHint icon={SearchX} title="No student-level issues" hint="Nobody is below thresholds or carrying a flagged balance right now." />
      ) : (
        <ul className="divide-y divide-border">
          {students.map((student) => (
            <li key={`${student.issue}-${student.admissionId}`}>
              <Link
                href="/students"
                className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-accent/40 sm:px-5"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <UserRound className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">
                    {student.studentName ?? 'Unnamed student'}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {student.batchName ?? 'No batch'}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <span
                    className={cn(
                      'inline-flex items-center rounded-full border px-1.5 py-px text-[10px] font-semibold uppercase tracking-wider',
                      SEVERITY_CHIP_CLASS[student.severity],
                    )}
                  >
                    {ISSUE_LABEL[student.issue]}
                  </span>
                  <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                    {student.issue === 'low_attendance'
                      ? `${student.attendancePercentage}% attendance`
                      : `${student.outstandingAmount?.toLocaleString('en-IN')} due`}
                  </p>
                </div>
                <ArrowUpRight
                  className="size-4 shrink-0 text-muted-foreground"
                  aria-hidden
                />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </SectionPanel>
  )
}

function EmptyHint({
  icon: Icon,
  title,
  hint,
}: {
  icon: ComponentType<{ className?: string }>
  title: string
  hint: string
}) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-4 py-8 text-center">
      <div className="flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Icon className="size-4" />
      </div>
      <p className="text-sm font-medium text-muted-foreground">{title}</p>
      <p className="max-w-xs text-xs text-muted-foreground">{hint}</p>
    </div>
  )
}

function RecentExamsPanel({
  exams,
}: {
  exams: InstituteOverview['exams']['recent'] | null
}) {
  return (
    <SectionPanel
      title="Recent exams"
      action={
        <Link
          href="/exams"
          className="text-xs font-medium text-primary hover:underline"
        >
          All exams
        </Link>
      }
    >
      {exams === null ? (
        <div className="space-y-2.5 px-4 py-4 sm:px-5">
          {[0, 1].map((i) => (
            <div key={i} className="h-6 w-full animate-pulse rounded-md bg-muted" />
          ))}
        </div>
      ) : exams.length === 0 ? (
        <EmptyHint
          icon={ClipboardList}
          title="No exams in this period"
          hint="Schedule an exam from the Exams screen to see it here."
        />
      ) : (
        <ul className="divide-y divide-border">
          {exams.map((exam) => (
            <li key={exam.id} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-foreground">{exam.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {shortDate(exam.examDate)} · {exam.batchName ?? 'No batch'}
                </p>
              </div>
              <span
                className={cn(
                  'shrink-0 rounded-full border px-1.5 py-px text-[10px] font-medium uppercase tracking-wide',
                  exam.status === 'completed'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                    : exam.status === 'cancelled'
                      ? 'border-red-500/30 bg-red-500/10 text-red-400'
                      : 'border-border bg-muted text-muted-foreground',
                )}
              >
                {exam.status}
              </span>
            </li>
          ))}
        </ul>
      )}
    </SectionPanel>
  )
}

function RecentPaymentsPanel({
  payments,
  money,
}: {
  payments: InstituteOverview['fees']['recentPayments'] | null
  money: (value: number) => string
}) {
  return (
    <SectionPanel
      title="Recent payments"
      description="Ledger receipts received inside the period."
    >
      {payments === null ? (
        <div className="space-y-2.5 px-4 py-4 sm:px-5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-6 w-full animate-pulse rounded-md bg-muted" />
          ))}
        </div>
      ) : payments.length === 0 ? (
        <EmptyHint
          icon={Receipt}
          title="No payments yet"
          hint="Record a fee receipt from a student's profile to see it here."
        />
      ) : (
        <ul className="divide-y divide-border">
          {payments.map((payment) => (
            <li key={payment.id} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-500">
                <Receipt className="size-3.5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-foreground">
                  {payment.studentName ?? 'Unnamed student'}
                </p>
                <p className="truncate text-xs capitalize text-muted-foreground">
                  {shortDate(payment.paymentDate)} · {payment.method.replace('_', ' ')}
                </p>
              </div>
              <span className="shrink-0 text-sm font-semibold tabular-nums text-foreground">
                {money(payment.amount)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </SectionPanel>
  )
}

function ActivityFeedPanel({
  activity,
}: {
  activity: InstituteOverview['activity'] | null
}) {
  return (
    <SectionPanel
      title="Recent activity"
      description="Admissions, receipts, exams and completed follow-ups — newest first."
    >
      {activity === null ? (
        <div className="space-y-2.5 px-4 py-4 sm:px-5">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-6 w-full animate-pulse rounded-md bg-muted" />
          ))}
        </div>
      ) : activity.length === 0 ? (
        <EmptyHint
          icon={CalendarCheck}
          title="Nothing has happened yet"
          hint="Institute-wide events appear here as your team works."
        />
      ) : (
        <ul className="divide-y divide-border">
          {activity.map((item) => {
            const Icon = ACTIVITY_ICON[item.kind]
            return (
              <li key={item.id}>
                <Link
                  href={item.href}
                  className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-accent/40 sm:px-5"
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                    <Icon className="size-3.5" />
                  </span>
                  <p className="min-w-0 flex-1 truncate text-sm text-foreground">
                    {item.text}
                  </p>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {shortDate(item.at)}
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </SectionPanel>
  )
}
