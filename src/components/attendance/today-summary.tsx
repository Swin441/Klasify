'use client';

// ============================================================
// TodayAttendanceSummary - Phase 15 compact daily operations strip
// for the Attendance screen.
//
// Shows today's scheduled classes with their session state and
// present/absent/late/pending counts. Clicking a class jumps the
// page straight to that batch+date register (via the existing
// deep-link state). Pending = roster students with no record row;
// they are NEVER auto-converted to absent.
// ============================================================

import { useEffect, useState } from 'react';
import { CalendarClock, RefreshCcw, UsersRound } from 'lucide-react';
import { todayLocalIsoDate } from '@/lib/admissions/ui';
import type { TodayAttendanceOverviewItem } from '@/lib/attendance-automation/service';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface TodayAttendanceSummaryProps {
  /** Bump to refetch (after saves/finalizations). */
  refreshKey: number;
  onOpen: (batchId: string, date: string) => void;
}

function stateChip(item: TodayAttendanceOverviewItem): {
  label: string;
  className: string;
} {
  if (!item.sessionId) {
    return { label: 'Not started', className: 'border-border bg-muted text-muted-foreground' };
  }
  if (item.sessionStatus === 'finalized') {
    return {
      label: 'Finalized',
      className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    };
  }
  if (item.counts.pending > 0) {
    return {
      label: 'Needs review',
      className: 'border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400',
    };
  }
  return {
    label: 'Awaiting responses',
    className: 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400',
  };
}

export function TodayAttendanceSummary({ refreshKey, onOpen }: TodayAttendanceSummaryProps) {
  const [items, setItems] = useState<TodayAttendanceOverviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const resp = await fetch('/api/attendance/overview/today');
        const body = (await resp.json().catch(() => null)) as {
          items?: TodayAttendanceOverviewItem[];
          error?: string;
        } | null;
        if (!resp.ok) {
          throw new Error(body?.error ?? `Could not load today's attendance (HTTP ${resp.status})`);
        }
        if (!cancelled) setItems(body?.items ?? []);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load today');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);
if (loading) {
    return (
      <section className="rounded-lg border border-border bg-card p-3 text-sm text-muted-foreground">
        Loading today&apos;s classes…
      </section>
    );
  }

  if (error) {
    return (
      <section className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/5 px-4 py-3 text-xs text-red-600 dark:text-red-400">
        <span className="min-w-0 flex-1 truncate">{error}</span>
        <Button type="button" variant="outline" size="sm" onClick={() => setError(null)}>
          <RefreshCcw className="size-3.5" /> Retry
        </Button>
      </section>
    );
  }

  if (items.length === 0) return null;

  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h2 className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        <CalendarClock className="size-3.5" /> Today&apos;s classes
      </h2>
      <ul className="flex flex-col gap-2">
        {items.map((item) => {
          const chip = stateChip(item);
          return (
            <li
              key={item.classId}
              className="flex flex-col gap-2 rounded-lg border border-border/60 bg-muted/30 p-2.5 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <p className="truncate text-sm font-medium text-foreground">{item.title}</p>
                  <span
                    className={cn(
                      'inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium',
                      chip.className,
                    )}
                  >
                    {chip.label}
                  </span>
                </div>
                <p className="truncate text-xs text-muted-foreground">
                  {item.batchName} · {item.startTime} – {item.endTime}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  <UsersRound className="mr-1 inline size-3" />
                  {item.studentTotal} students ·{' '}
                  <span className="text-emerald-600 dark:text-emerald-400">
                    {item.counts.present} present
                  </span>
                  {item.counts.late > 0 ? (
                    <>
                      {' · '}
                      <span className="text-amber-600 dark:text-amber-400">
                        {item.counts.late} late
                      </span>
                    </>
                  ) : null}
                  {item.counts.absent > 0 ? (
                    <>
                      {' · '}
                      <span className="text-red-600 dark:text-red-400">
                        {item.counts.absent} absent
                      </span>
                    </>
                  ) : null}
                  {item.counts.pending > 0 ? (
                    <>
                      {' · '}
                      <span className="font-medium text-sky-600 dark:text-sky-400">
                        {item.counts.pending} pending
                      </span>
                    </>
                  ) : null}
                </p>
              </div>
              {item.sessionId ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={() => onOpen(item.batchId, todayLocalIsoDate())}
                >
                  Review attendance
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}