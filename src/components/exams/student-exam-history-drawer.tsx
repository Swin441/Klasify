'use client';

// ============================================================
// StudentExamHistoryDrawer - right-side sheet with one student's
// exam history (Phase 7).
//
// Data comes exclusively from the account-scoped endpoint
// GET /api/students/[admissionId]/exam-history (ownership enforced
// server-side; a foreign or unknown admission yields 404). Totals
// and percentages arrive already computed from the service - this
// component only formats. State resets whenever the open flag or
// the selected student changes.
// ============================================================

import { useEffect, useRef, useState } from 'react';
import {
  GraduationCap,
  Loader2,
  RotateCcw,
  SearchX,
  TriangleAlert,
} from 'lucide-react';
import type { ExamHistoryRow } from '@/lib/exams/service';
import { formatScore } from '@/lib/exams/ui';
import { formatAdmissionDate } from '@/lib/admissions/ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

interface StudentExamHistoryDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The admission whose history should be shown; null renders nothing. */
  admissionId: string | null;
  studentName?: string | null;
}

const ABSENT_BADGE =
  'border-red-500/40 bg-red-500/15 text-red-600 dark:text-red-400';

export function StudentExamHistoryDrawer({
  open,
  onOpenChange,
  admissionId,
  studentName,
}: StudentExamHistoryDrawerProps) {
  const [history, setHistory] = useState<ExamHistoryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  // Guards against out-of-order responses when switching students fast.
  const requestRef = useRef(0);

  useEffect(() => {
    setHistory([]);
    setError(null);
    if (!open || !admissionId) {
      setLoading(false);
      return;
    }
    const requestId = ++requestRef.current;
    setLoading(true);
    (async () => {
      try {
        const resp = await fetch(
          `/api/students/${encodeURIComponent(admissionId)}/exam-history`,
        );
        const body = (await resp.json().catch(() => null)) as
          | { history?: ExamHistoryRow[]; error?: string }
          | null;
        if (requestRef.current !== requestId) return;
        if (!resp.ok) {
          throw new Error(body?.error ?? `Could not load (HTTP ${resp.status})`);
        }
        setHistory(body?.history ?? []);
      } catch (err) {
        if (requestRef.current !== requestId) return;
        setError(
          err instanceof Error ? err.message : 'Could not load exam history',
        );
      } finally {
        if (requestRef.current === requestId) setLoading(false);
      }
    })();
  }, [open, admissionId, retryNonce]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <GraduationCap className="size-4 text-primary" />
            Exam history
          </SheetTitle>
          <p className="text-sm text-muted-foreground">
            {studentName ?? 'Student'}
          </p>
        </SheetHeader>

        <div className="flex-1">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-5 animate-spin" />
              Loading history…
            </div>
          ) : error ? (
            <div className="flex flex-col items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/5 p-3 sm:flex-row sm:items-center">
              <TriangleAlert className="size-5 shrink-0 text-red-500" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-red-600 dark:text-red-400">
                  Could not load exam history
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
          ) : history.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-12 text-center">
              <SearchX className="size-8 text-muted-foreground" />
              <p className="text-sm font-medium">No exams yet</p>
              <p className="max-w-[240px] text-xs text-muted-foreground">
                Once results are entered for this student&apos;s batch exams,
                they will appear here.
              </p>
            </div>
          ) : (
            <>
              <p className="mb-2 text-xs text-muted-foreground">
                {history.length}{' '}
                {history.length === 1 ? 'exam' : 'exams'} · newest first
              </p>
              <ul className="space-y-2">
                {history.map((row) => (
                  <li
                    key={row.exam_id}
                    className="rounded-lg border border-border px-3 py-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">
                          {row.exam_name}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {formatAdmissionDate(row.exam_date)}
                          {row.batch_name ? ` · ${row.batch_name}` : ''}
                        </p>
                      </div>
                      {row.absent ? (
                        <Badge variant="outline" className={ABSENT_BADGE}>
                          Absent
                        </Badge>
                      ) : (
                        <span className="shrink-0 text-sm font-semibold">
                          {formatScore(row.total_obtained, row.total_maximum)}
                        </span>
                      )}
                    </div>
                    {!row.absent && row.percentage != null ? (
                      <p className="mt-1 text-right text-xs font-medium text-primary">
                        {row.percentage}%
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}