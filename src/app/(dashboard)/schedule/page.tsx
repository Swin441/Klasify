'use client';

// ============================================================
// Schedule (/schedule) — Phase 14 daily operations command centre.
//
// ONE bounded fetch per view: Today → GET /api/schedule/today,
// This Week → GET /api/schedule?from&to (Monday..Sunday, local).
// Create / recurring / detail reuse the existing Sheet patterns;
// attendance reuses the existing /attendance screen via deep link
// after POST /api/schedule/[id]/attendance. Cancellation is a status
// transition (PATCH status=cancelled) — records are never deleted.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarRange,
  ClipboardCheck,
  Loader2,
  Plus,
  RefreshCcw,
  Repeat,
  SearchX,
  TriangleAlert,
  UserRound,
} from 'lucide-react';
import { toast } from 'sonner';
import type { ScheduledClassRow } from '@/lib/schedule/types';
import { todayLocalIsoDate } from '@/lib/admissions/ui';
import { useAuth } from '@/hooks/use-auth';
import { cn } from '@/lib/utils';
import { attendanceStateBadgeClass, attendanceStateForClass, attendanceStateLabel } from '@/lib/attendance-automation/ui';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { CreateClassSheet } from '@/components/schedule/create-class-sheet';
import { CreateRecurringSheet } from '@/components/schedule/create-recurring-sheet';
import { ClassDetailSheet } from '@/components/schedule/class-detail-sheet';
import { useStartAttendance } from '@/components/schedule/use-start-attendance';

type Tab = 'today' | 'week';

interface WeekGroup {
  date: string;
  classes: ScheduledClassRow[];
}

// The sheet dropdown option shape mirrors /api/batches rows
// ({ id, name, course_id }) as consumed by the attendance page.
interface BatchOption {
  id: string;
  name: string;
  course_id: string | null;
}

// ------------------------------------------------------------
// Local pure helpers (mirrors lib/schedule/ui helpers)
// ------------------------------------------------------------

function fmtTime(value: string): string {
  const parts = value.split(':');
  const h = Number(parts[0] ?? 0);
  const m = Number(parts[1] ?? 0);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, '0')} ${suffix}`;
}

function statusLabel(status: ScheduledClassRow['status']): string {
  if (status === 'completed') return 'Completed';
  if (status === 'cancelled') return 'Cancelled';
  return 'Scheduled';
}

function statusBadgeClass(status: ScheduledClassRow['status']): string {
  if (status === 'completed') return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400';
  if (status === 'cancelled') return 'border-red-500/30 bg-red-500/10 text-red-400';
  return 'border-sky-500/30 bg-sky-500/10 text-sky-400';
}

function isoOf(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return isoOf(d);
}

function mondayOf(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  return addDays(iso, -((d.getDay() + 6) % 7));
}

function weekRangeOf(todayIso: string): { start: string; end: string } {
  const start = mondayOf(todayIso);
  return { start, end: addDays(start, 6) };
}

function fmtDayLabel(dateIso: string, todayIso: string): string {
  if (dateIso === todayIso) return 'Today';
  if (dateIso === addDays(todayIso, 1)) return 'Tomorrow';
  const d = new Date(`${dateIso}T00:00:00`);
  const weekday = d.toLocaleDateString(undefined, { weekday: 'long' });
  const monthDay = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `${weekday} · ${monthDay}`;
}

function groupByDay(rows: ScheduledClassRow[]): WeekGroup[] {
  const sorted = [...rows].sort((a, b) =>
    a.class_date === b.class_date
      ? a.start_time.localeCompare(b.start_time)
      : a.class_date.localeCompare(b.class_date),
  );
  const groups: WeekGroup[] = [];
  const byDate = new Map<string, WeekGroup>();
  for (const cls of sorted) {
    let group = byDate.get(cls.class_date);
    if (!group) {
      group = { date: cls.class_date, classes: [] };
      byDate.set(cls.class_date, group);
      groups.push(group);
    }
    group.classes.push(cls);
  }
  return groups;
}

function nextOfClass(
  rows: ScheduledClassRow[],
  todayIso: string,
): ScheduledClassRow | null {
  const now = new Date();
  const nowTime = `${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes(),
  ).padStart(2, '0')}`;
  return (
    rows.find(
      (c) =>
        c.status === 'scheduled' &&
        (c.class_date > todayIso ||
          (c.class_date === todayIso && c.start_time >= nowTime)),
    ) ?? null
  );
}

export default function SchedulePage() {
  const { canSendMessages } = useAuth()
  const canEdit = canSendMessages

  const [tab, setTab] = useState<Tab>('today')
  const todayIso = useMemo(() => todayLocalIsoDate(), [])
  const [todayClasses, setTodayClasses] = useState<ScheduledClassRow[]>([])
  const [weekStart] = useState(mondayOf(todayIso))
  const [weekClasses, setWeekClasses] = useState<ScheduledClassRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  const [batches, setBatches] = useState<BatchOption[]>([])
  const [createOpen, setCreateOpen] = useState(false)
  const [recurringOpen, setRecurringOpen] = useState(false)
  const [detailCls, setDetailCls] = useState<ScheduledClassRow | null>(null)
  const [editCls, setEditCls] = useState<ScheduledClassRow | null>(null)
  // One-click attendance from the class cards (Today + This Week).
  const { start: startAttendance, startingId: attendanceStartingId } =
    useStartAttendance()

  // Batch options for the create sheets — convenience only; a failed
  // fetch just leaves the selectors empty.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const resp = await fetch('/api/batches')
        const body = await resp.json().catch(() => null)
        if (cancelled) return
        setBatches((body?.batches ?? []) as BatchOption[])
      } catch {
        if (!cancelled) setBatches([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const loadToday = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const resp = await fetch('/api/schedule/today')
      const body = await resp.json().catch(() => null)
      if (!resp.ok) {
        throw new Error(body?.error ?? `Could not load today's classes (HTTP ${resp.status})`)
      }
      setTodayClasses((body?.classes ?? []) as ScheduledClassRow[])
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load today's classes")

    } finally {
      setLoading(false)
    }
  }, [])

  const loadWeek = useCallback(async () => {
    setLoading(true)
    setError(null)
    const { start, end } = weekRangeOf(weekStart)
    try {
      const params = new URLSearchParams({ from: start, to: end })
      const resp = await fetch(`/api/schedule?${params.toString()}`)
      const body = await resp.json().catch(() => null)
      if (!resp.ok) {
        throw new Error(body?.error ?? `Could not load week (HTTP ${resp.status})`)
      }
      setWeekClasses((body?.classes ?? []) as ScheduledClassRow[])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the week')
    } finally {
      setLoading(false)
    }
  }, [weekStart])

  useEffect(() => {
    if (tab === 'today') void loadToday()
    else void loadWeek()
  }, [tab, loadToday, loadWeek, reloadTick])

  const refresh = useCallback(() => {
    setReloadTick((t) => t + 1)
  }, [])

  const weekGroups = useMemo(() => groupByDay(weekClasses), [weekClasses])
  const nextClass = useMemo(() => nextOfClass(todayClasses, todayIso), [todayClasses, todayIso])

  const openDetail = useCallback((cls: ScheduledClassRow) => setDetailCls(cls), [])
  const onSheetClose = useCallback(() => {
    setDetailCls(null)
    refresh()
  }, [refresh])

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-foreground">
            <CalendarRange className="size-6 text-primary" />
            Schedule
          </h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Today&apos;s classes, the week ahead and daily operations.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canEdit ? (
            <>
              <Button type="button" variant="outline" onClick={() => setRecurringOpen(true)}>
                <Repeat className="mr-1.5 size-4" />
                Create Recurring
              </Button>
              <Button type="button" onClick={() => setCreateOpen(true)}>
                <Plus className="mr-1.5 size-4" />
                Create Class
              </Button>
            </>
          ) : null}
          <button
            type="button"
            onClick={refresh}
            disabled={loading}
            aria-label="Refresh schedule"
            className="inline-flex size-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
          >
            <RefreshCcw className={cn('size-3.5', loading && 'animate-spin')} />
          </button>
        </div>
      </div>
      {/* Tabs */}
      <div className="mb-4 flex items-center gap-1 rounded-lg bg-muted/60 p-1" role="tablist" aria-label="Schedule view">
        {(['today', 'week'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
              tab === t
                ? 'bg-secondary text-secondary-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {t === 'today' ? 'Today' : 'This Week'}
          </button>
        ))}
      </div>

      {/* Error */}
      {error !== null ? (
        <section className="flex flex-col items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/5 p-4 sm:flex-row sm:items-center">
          <TriangleAlert className="size-5 shrink-0 text-red-500" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-red-600 dark:text-red-400">Could not load schedule</p>
            <p className="mt-0.5 break-words text-xs text-muted-foreground">{error}</p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={refresh}>
            <RefreshCcw className="size-4" /> Retry
          </Button>
        </section>
      ) : loading ? (
        <ScheduleSkeleton />
      ) : tab === 'today' ? (
        <TodayView
          classes={todayClasses}
          todayIso={todayIso}
          nextClass={nextClass}
          canEdit={canEdit}
          onOpen={openDetail}
          onAttendance={(cls) =>
            void startAttendance({
              classId: cls.id,
              batchId: cls.batch_id,
              classDate: cls.class_date,
            })
          }
          attendanceStartingId={attendanceStartingId}
        />
      ) : (
        <WeekView
          groups={weekGroups}
          todayIso={todayIso}
          canEdit={canEdit}
          onOpen={openDetail}
          onAttendance={(cls) =>
            void startAttendance({
              classId: cls.id,
              batchId: cls.batch_id,
              classDate: cls.class_date,
            })
          }
          attendanceStartingId={attendanceStartingId}
        />
      )}

      <CreateClassSheet
        open={createOpen}
        batches={batches}
        editClass={editCls}
        onOpenChange={(next) => {
          setCreateOpen(next)
          if (!next) {
            setEditCls(null)
            refresh()
          }
        }}
        onSaved={() => {
          setCreateOpen(false)
          setEditCls(null)
          refresh()
        }}
      />
      <CreateRecurringSheet
        open={recurringOpen}
        batches={batches}
        onOpenChange={(next) => {
          setRecurringOpen(next)
          if (!next) refresh()
        }}
        onCreated={(created) => {
          setRecurringOpen(false)
          refresh()
          toast.success(
            created === 1 ? 'Created 1 class' : `Created ${created} classes`,
          )
        }}
      />
      <ClassDetailSheet
        open={detailCls !== null}
        cls={detailCls}
        canEdit={canEdit}
        onOpenChange={(next) => {
          if (!next) onSheetClose()
        }}
        onEdit={(cls) => {
          setDetailCls(null)
          setEditCls(cls)
          setCreateOpen(true)
        }}
        onChanged={() => {
          setDetailCls(null)
          refresh()
        }}
      />
    </div>
  )
}

function TodayView({
  classes,
  todayIso,
  nextClass,
  canEdit,
  onOpen,
  onAttendance,
  attendanceStartingId,
}: {
  classes: ScheduledClassRow[]
  todayIso: string
  nextClass: ScheduledClassRow | null
  canEdit: boolean
  onOpen: (cls: ScheduledClassRow) => void
  onAttendance: (cls: ScheduledClassRow) => void
  attendanceStartingId: string | null
}) {
  if (classes.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border py-16 text-center">
        <SearchX className="size-8 text-muted-foreground" />
        <p className="text-sm font-medium">No classes today</p>
        <p className="max-w-sm text-xs text-muted-foreground">
          {todayIso === todayLocalIsoDate()
            ? 'Create a class or recurring schedule to get started.'
            : 'No classes scheduled for this date.'}
        </p>
      </div>
    )
  }

  const nextId = nextClass?.id
  return (
    <div className="flex flex-col gap-3">
      {nextClass ? (
        <section className="rounded-xl border border-primary/40 bg-primary/5 p-4">
          <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-primary">
            Next up
          </p>
          <ClassCard cls={nextClass} todayIso={todayIso} isNext canEdit={canEdit} onOpen={onOpen} onAttendance={onAttendance} attendancePending={attendanceStartingId === nextClass.id} />
        </section>
      ) : null}
      <ul className="flex flex-col gap-2">
        {classes.map((cls) => (
          <ClassCard
            key={cls.id}
            cls={cls}
            todayIso={todayIso}
            isNext={cls.id === nextId}
            canEdit={canEdit}
            onOpen={onOpen}
            onAttendance={onAttendance}
            attendancePending={attendanceStartingId === cls.id}
          />
        ))}
      </ul>
    </div>
  )
}

function WeekView({
  groups,
  todayIso,
  canEdit,
  onOpen,
  onAttendance,
  attendanceStartingId,
}: {
  groups: WeekGroup[]
  todayIso: string
  canEdit: boolean
  onOpen: (cls: ScheduledClassRow) => void
  onAttendance: (cls: ScheduledClassRow) => void
  attendanceStartingId: string | null
}) {
  if (groups.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border py-16 text-center">
        <SearchX className="size-8 text-muted-foreground" />
        <p className="text-sm font-medium">No classes this week</p>
        <p className="max-w-sm text-xs text-muted-foreground">
          No classes scheduled for this week.
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <section key={group.date}>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {fmtDayLabel(group.date, todayIso)}
          </p>
          <ul className="flex flex-col gap-2">
            {group.classes.map((cls) => (
              <ClassCard
                key={cls.id}
                cls={cls}
                todayIso={todayIso}
                isNext={false}
                canEdit={canEdit}
                onOpen={onOpen}
                onAttendance={onAttendance}
                attendancePending={attendanceStartingId === cls.id}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function ClassCard({
  cls,
  isNext,
  canEdit,
  onOpen,
  onAttendance,
  attendancePending,
}: {
  cls: ScheduledClassRow
  todayIso: string
  isNext: boolean
  canEdit: boolean
  onOpen: (cls: ScheduledClassRow) => void
  onAttendance: (cls: ScheduledClassRow) => void
  attendancePending: boolean
}) {
  const batchName = cls.batch?.name ?? 'Unknown batch'
  const courseName = cls.batch?.course?.name ?? null
  const topicLine = [cls.subject, cls.topic].filter(Boolean).join(' · ')
  const attendanceState = attendanceStateForClass(cls)

  return (
    <li
      className={cn(
        'flex flex-col gap-2 rounded-xl border bg-card p-4 sm:flex-row sm:items-center',
        isNext ? 'border-primary/40' : 'border-border',
      )}
    >
      <div className="flex items-center gap-3 sm:w-40 shrink-0">
        <div className="text-center">
          <p className="text-sm font-semibold text-foreground">{fmtTime(cls.start_time)}</p>
          <p className="text-xs text-muted-foreground">{fmtTime(cls.end_time)}</p>
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="truncate text-sm font-medium text-foreground">
            {cls.title || topicLine || batchName}
          </p>
          <Badge variant="outline" className={`shrink-0 ${statusBadgeClass(cls.status)}`}>
            {statusLabel(cls.status)}
          </Badge>
          <Badge variant="outline" className={`shrink-0 ${attendanceStateBadgeClass(attendanceState)}`}>
            {attendanceStateLabel(attendanceState)}
          </Badge>
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {batchName}
          {courseName ? ` · ${courseName}` : ''}
        </p>
        {cls.instructor ? (
          <p className="truncate text-xs text-muted-foreground">
            <UserRound className="mr-1 inline size-3" />
            {cls.instructor}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-2 sm:shrink-0">
        {canEdit && cls.status !== 'cancelled' ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={attendancePending}
            onClick={() => onAttendance(cls)}
          >
            {attendancePending ? (
              <Loader2 className="mr-1.5 size-4 animate-spin" />
            ) : (
              <ClipboardCheck className="mr-1.5 size-4" />
            )}
            Attendance
          </Button>
        ) : null}
        <Button type="button" variant="outline" size="sm" onClick={() => onOpen(cls)}>
          Open
        </Button>
      </div>
    </li>
  )
}

function ScheduleSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-24 animate-pulse rounded-xl border border-border bg-card" />
      ))}
    </div>
  )
}
