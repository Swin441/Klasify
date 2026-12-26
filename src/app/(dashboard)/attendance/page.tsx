'use client';
import { apiFetch } from "@/lib/api-client";

// ============================================================
// Attendance (/attendance) — Phase 5 operations UI.
//
// Daily register workflow: pick a batch → today's date (local)
// loads the roster + existing statuses → mark present/absent/late
// → save. All reads/writes go through the existing account-scoped
// attendance API; this screen adds no backend.
//
// GET .../roster returns explicit, non-overlapping fields per row:
//
//   admission_status   – admission lifecycle ('admitted'|'cancelled')
//   attendance_status  – the mark ('present'|'absent'|'late')
//   student_name/_phone – resolved server-side via contact embedding
//
// so the page renders real names with no extra client-side joins.
// ============================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, RotateCcw, SearchX, TriangleAlert, UsersRound } from 'lucide-react';
import { toast } from 'sonner';
import { todayLocalIsoDate } from '@/lib/admissions/ui';
import type { AttendanceStatus } from '@/lib/attendance/validation';
import type { RosterEntryRow } from '@/lib/attendance/service';
import { normalizeStatus, type RosterEntry } from '@/lib/attendance/ui';
import { TodayAttendanceSummary } from '@/components/attendance/today-summary';
import { RosterEditor } from '@/components/attendance/roster-editor';
import { StudentAttendanceHistoryDrawer } from '@/components/attendance/student-attendance-history-drawer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/hooks/use-auth';

interface BatchOption {
  id: string;
  name: string;
  course_id: string;
}
interface RosterResponse {
  session: { id: string } | null;
  roster: RosterEntryRow[];
}

const SELECT_CLASS =
  'h-9 rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60';

export default function AttendancePage() {
  const { canSendMessages } = useAuth();
  const canEdit = canSendMessages;

  const today = useMemo(() => todayLocalIsoDate(), []);
  const [batches, setBatches] = useState<BatchOption[]>([]);
  const [batchId, setBatchId] = useState('');
  const [date, setDate] = useState(today);
  const [entries, setEntries] = useState<RosterEntry[]>([]);
  const [loadingBatches, setLoadingBatches] = useState(true);
  const [loadingRoster, setLoadingRoster] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  // Phase 15: the loaded session id (for finalization) and a key used
  // to refetch today's attendance overview after a save/finalize.
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [summaryRefreshKey, setSummaryRefreshKey] = useState(0);
  // The roster entry whose history drawer is open (null = closed).
  const [historyStudent, setHistoryStudent] = useState<RosterEntry | null>(null);

  // Guards against out-of-order roster responses when the user
  // flips batch/date quickly; only the newest request may land.
  const requestRef = useRef(0);

  // Phase 14 deep-link support: /attendance?batch=<id>&date=YYYY-MM-DD
  // (the Schedule page's "Mark Attendance" action links here). Read
  // once on mount; explicit user selections afterwards always win.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const batchParam = params.get('batch');
    const dateParam = params.get('date');
    if (batchParam) setBatchId(batchParam);
    if (dateParam) setDate(dateParam);
    // Runs once on mount — the deep link is initial state, not live sync.
  }, []);

  // Catalog options for the batch selector. Failure degrades to the
  // empty select state — the same convention as /students filters.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const resp = await fetch('/api/batches');
        const body = await resp.json().catch(() => null);
        if (cancelled) return;
        setBatches((body?.batches ?? []) as BatchOption[]);
      } catch {
        // Non-fatal: the selector just stays empty.
      } finally {
        if (!cancelled) setLoadingBatches(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadRoster = useCallback(
    async (selectedBatch: string, selectedDate: string) => {
      if (!selectedBatch) {
        setEntries([]);
        setLoadError(null);
        return;
      }
      const requestId = ++requestRef.current;
      setLoadingRoster(true);
      setLoadError(null);
      try {
        const resp = await fetch(
          `/api/attendance/batches/${encodeURIComponent(selectedBatch)}/roster?date=${encodeURIComponent(selectedDate)}`,
        );
        const body = (await resp.json().catch(() => null)) as
          | (RosterResponse & { error?: string })
          | null;
        if (!resp.ok) {
          throw new Error(
            body?.error ?? `Could not load the roster (HTTP ${resp.status})`,
          );
        }
        const mapped = ((body?.roster ?? []) as RosterEntryRow[]).map(
          (row): RosterEntry => ({
            admissionId: row.admission_id,
            displayName: row.student_name?.trim() || 'Unnamed student',
            subtitle: row.student_phone?.trim() ?? '',
            status: normalizeStatus(row.attendance_status),
            pending: row.pending ?? false,
          }),
        );
        if (requestRef.current !== requestId) return; // stale response
        setEntries(mapped);
        setSessionId(body?.session?.id ?? null);
      } catch (error) {
        if (requestRef.current !== requestId) return; // stale response
        setEntries([]);
        setLoadError(
          error instanceof Error ? error.message : 'Could not load the roster',
        );
      } finally {
        if (requestRef.current === requestId) setLoadingRoster(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadRoster(batchId, date);
  }, [batchId, date, loadRoster]);

  async function handleSave(
    records: Array<{ admission_id: string; status: AttendanceStatus }>,
  ) {
    if (!batchId) return;
    setSaving(true);
    try {
      const resp = await apiFetch(
        `/api/attendance/batches/${encodeURIComponent(batchId)}/session`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ date, records }),
        },
      );
      const body = (await resp.json().catch(() => null)) as
        | { sessionId?: string; error?: string }
        | null;
      if (!resp.ok) {
        throw new Error(body?.error ?? `Could not save attendance (HTTP ${resp.status})`);
      }
      toast.success(`Attendance saved for ${date}`);
      // Refresh from the server so the editor mirrors canonical state
      // (also re-seeds the drafts and clears any local drift).
      await loadRoster(batchId, date);
      setSummaryRefreshKey((key) => key + 1);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save attendance');
    } finally {
      setSaving(false);
    }
  }

  const selectedBatchName = batches.find((batch) => batch.id === batchId)?.name;

  async function handleFinalize(fillPendingPresent: boolean) {
    if (!sessionId || finalizing) return;
    setFinalizing(true);
    try {
      const resp = await apiFetch(
        `/api/attendance/sessions/${encodeURIComponent(sessionId)}/finalize`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fillPendingPresent }),
        },
      );
      const body = (await resp.json().catch(() => null)) as
        | { outcome?: string; error?: string }
        | null;
      if (!resp.ok) {
        throw new Error(body?.error ?? `Could not finalize attendance (HTTP ${resp.status})`);
      }
      toast.success(fillPendingPresent ? 'Attendance finalised' : 'Attendance finalised');
      await loadRoster(batchId, date);
      setSummaryRefreshKey((key) => key + 1);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not finalize attendance');
    } finally {
      setFinalizing(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 p-4 lg:p-6">
      <header>
        <h1 className="text-xl font-semibold tracking-tight">Attendance</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Review today&apos;s classes, confirm Pending students and finalise.
        </p>
      </header>

      <TodayAttendanceSummary
        refreshKey={summaryRefreshKey}
        onOpen={(batch, date) => {
          setBatchId(batch);
          setDate(date);
        }}
      />

      <section className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-4">
        <div className="space-y-1.5">
          <label htmlFor="attendance-batch" className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Batch
          </label>
          <select
            id="attendance-batch"
            value={batchId}
            disabled={loadingBatches}
            onChange={(event) => setBatchId(event.target.value)}
            className={SELECT_CLASS}
          >
            <option value="">
              {loadingBatches ? 'Loading batches…' : 'Select a batch'}
            </option>
            {batches.map((batch) => (
              <option key={batch.id} value={batch.id}>
                {batch.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="attendance-date" className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            <CalendarDays className="size-3.5" /> Date
          </label>
          <Input
            id="attendance-date"
            type="date"
            value={date}
            onChange={(event) => setDate(event.target.value || today)}
            className="h-9 w-44"
          />
        </div>
        {selectedBatchName ? (
          <p className="ml-auto self-center text-sm text-muted-foreground">
            {selectedBatchName} · {date}
          </p>
        ) : null}
      </section>

      {!batchId ? (
        <section className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border bg-card px-6 py-14 text-center">
          <UsersRound className="size-8 text-muted-foreground" />
          <p className="text-sm font-medium">Select a batch to take attendance</p>
          <p className="max-w-sm text-xs text-muted-foreground">
            Pick a batch above to load its roster for the selected date.
          </p>
        </section>
      ) : loadError ? (
        <section className="flex flex-col items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/5 px-4 py-4 sm:flex-row sm:items-center">
          <TriangleAlert className="size-5 shrink-0 text-red-500" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-red-600 dark:text-red-400">
              Could not load attendance
            </p>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{loadError}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadRoster(batchId, date)}
          >
            <RotateCcw className="size-4" /> Retry
          </Button>
        </section>
      ) : loadingRoster ? (
        <section className="rounded-lg border border-border bg-card px-4 py-12 text-center text-sm text-muted-foreground">
          Loading roster…
        </section>
      ) : entries.length === 0 ? (
        <section className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border bg-card px-6 py-14 text-center">
          <SearchX className="size-8 text-muted-foreground" />
          <p className="text-sm font-medium">No students in this batch yet</p>
          <p className="max-w-sm text-xs text-muted-foreground">
            Admit students to this batch and their names will appear here.
          </p>
        </section>
      ) : (
        <section className="rounded-lg border border-border bg-card p-4">
          <RosterEditor
            entries={entries}
            canEdit={canEdit}
            saving={saving}
            onSave={handleSave}
            onOpenHistory={setHistoryStudent}
            sessionId={sessionId}
            finalizing={finalizing}
            onFinalize={() => void handleFinalize(true)}
          />
        </section>
      )}

      <StudentAttendanceHistoryDrawer
        open={historyStudent !== null}
        onOpenChange={(next) => {
          if (!next) setHistoryStudent(null);
        }}
        student={historyStudent}
        batchName={selectedBatchName ?? null}
      />
    </div>
  );
}

