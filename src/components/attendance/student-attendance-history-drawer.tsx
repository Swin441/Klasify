'use client';

// ============================================================
// StudentAttendanceHistoryDrawer — right-side sheet showing one
// student's full attendance record.
//
// Data comes exclusively from the existing account-scoped endpoint
// GET /api/attendance/students/[admissionId]/history (ownership is
// enforced server-side; a foreign or unknown admission yields 404).
// Summary counts, percentage and reverse-chronological ordering are
// computed client-side by the pure helpers in lib/attendance/ui.
// State resets whenever the open flag or selected student changes,
// so a previously viewed student's rows can never appear stale.
// ============================================================

import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, RotateCcw, SearchX, TriangleAlert } from 'lucide-react';
import type { AttendanceStatus } from '@/lib/attendance/validation';
import type { AttendanceHistoryRow } from '@/lib/attendance/service';
import {
  attendancePercentage,
  normalizeStatus,
  sortHistoryDesc,
  summarizeHistory,
  type RosterEntry,
} from '@/lib/attendance/ui';
import { formatAdmissionDate } from '@/lib/admissions/ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

interface StudentAttendanceHistoryDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The roster entry whose history should be shown; null renders nothing. */
  student: RosterEntry | null;
  /** Decorative context taken from the parent's already-loaded data. */
  batchName?: string | null;
}

const STATUS_BADGE: Record<
  AttendanceStatus,
  { label: string; className: string }
> = {
  present: {
    label: 'Present',
    className:
      'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  },
  absent: {
    label: 'Absent',
    className:
      'border-red-500/40 bg-red-500/15 text-red-600 dark:text-red-400',
  },
  late: {
    label: 'Late',
    className:
      'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-400',
  },
};

export function StudentAttendanceHistoryDrawer({
  open,
  onOpenChange,
  student,
  batchName,
}: StudentAttendanceHistoryDrawerProps) {
  const [history, setHistory] = useState<AttendanceHistoryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  // Guards against out-of-order responses when switching students fast.
  const requestRef = useRef(0);

  useEffect(() => {
    // Clear immediately so a previously viewed student's data can
    // never flash while the new request is in flight.
    setHistory([]);
    setError(null);
    if (!open || !student) {
      setLoading(false);
      return;
    }
    const requestId = ++requestRef.current;
    setLoading(true);
    (async () => {
      try {
        const resp = await fetch(
          `/api/attendance/students/${encodeURIComponent(student.admissionId)}/history`,
        );
        const body = (await resp.json().catch(() => null)) as
          | { history?: AttendanceHistoryRow[]; error?: string }
          | null;
        if (requestRef.current !== requestId) return;
        if (!resp.ok) {
          throw new Error(
            body?.error ?? `Could not load attendance history (HTTP ${resp.status})`,
          );
        }
        setHistory(body?.history ?? []);
      } catch (err) {
        if (requestRef.current !== requestId) return;
        setError(
          err instanceof Error ? err.message : 'Could not load attendance history',
        );
      } finally {
        if (requestRef.current === requestId) setLoading(false);
      }
    })();
  }, [open, student, retryNonce]);

  const summary = useMemo(() => summarizeHistory(history), [history]);
  const percentage = useMemo(() => attendancePercentage(summary), [summary]);
  const ordered = useMemo(() => sortHistoryDesc(history), [history]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="space-y-1 border-b border-border p-4 pr-12 text-left">
          <SheetTitle className="text-base font-semibold">
            {student?.displayName ?? 'Student'}
          </SheetTitle>
          <p className="text-xs text-muted-foreground">
            {[
              batchName,
              student ? `Admission #${student.admissionId.slice(0, 8)}` : null,
            ]
              .filter(Boolean)
              .join(' · ') || 'Attendance record'}
          </p>
          {student?.subtitle ? (
            <p className="text-xs text-muted-foreground">{student.subtitle}</p>
          ) : null}
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loading ? (
            <div className="flex flex-col items-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-5 animate-spin" />
              Loading attendance…
            </div>
          ) : error ? (
            <div className="flex flex-col items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/5 p-3 sm:flex-row sm:items-center">
              <TriangleAlert className="size-5 shrink-0 text-red-500" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-red-600 dark:text-red-400">
                  Could not load history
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
          ) : history.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-12 text-center">
              <SearchX className="size-8 text-muted-foreground" />
              <p className="text-sm font-medium">No attendance records yet</p>
              <p className="max-w-[240px] text-xs text-muted-foreground">
                Once sessions are saved for this student, their history will
                appear here.
              </p>
            </div>
          ) : (
            <>
              <section className="mb-4 rounded-lg border border-border bg-muted/40 p-3">
                <div className="grid grid-cols-4 gap-2 text-center">
                  {(
                    [
                      { label: 'Total', value: summary.total },
                      { label: 'Present', value: summary.present },
                      { label: 'Absent', value: summary.absent },
                      { label: 'Late', value: summary.late },
                    ] as const
                  ).map((stat) => (
                    <div key={stat.label}>
                      <p className="text-lg font-semibold leading-tight">{stat.value}</p>
                      <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
                        {stat.label}
                      </p>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-center text-xs text-muted-foreground">
                  {percentage === null
                    ? 'No attendance recorded yet'
                    : `${percentage}% attendance · Late counts as attended`}
                </p>
              </section>

              <ul className="space-y-2">
                {ordered.map((row, index) => {
                  const badge =
                    STATUS_BADGE[normalizeStatus(row.status)] ?? STATUS_BADGE.present;
                  return (
                    <li
                      key={`${row.session_date}-${row.marked_at}-${index}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
                    >
                      <span className="text-sm">{formatAdmissionDate(row.session_date)}</span>
                      <Badge variant="outline" className={badge.className}>
                        {badge.label}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}