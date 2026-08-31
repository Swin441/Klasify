'use client';

// ============================================================
// RosterEditor — the fast daily mark-the-register table.
//
// Presentation + local draft state over entries already scoped
// server-side by GET /api/attendance/batches/[batchId]/roster.
// Statuses are drafted locally; onSave hands the full payload to
// the parent, which owns the POST + refresh. A single writer keeps
// the flow predictable and `saving` prevents double submissions.
// ============================================================

import { useMemo, useState } from 'react';
import { CheckCheck, CheckCircle2, Clock, Loader2, Save, XCircle } from 'lucide-react';
import type { AttendanceStatus } from '@/lib/attendance/validation';
import {
  buildSavePayload,
  markAllPresent,
  summarizeRoster,
  type RosterEntry,
} from '@/lib/attendance/ui';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';

interface RosterEditorProps {
  entries: RosterEntry[];
  /** False for viewer roles — the API rejects their writes anyway. */
  canEdit: boolean;
  saving: boolean;
  onSave: (records: ReturnType<typeof buildSavePayload>) => void | Promise<void>;
  /**
   * When provided, student names become buttons that open the
   * attendance history drawer. Status editing stays on the right-hand
   * side so the two interactions never overlap.
   */
  onOpenHistory?: (entry: RosterEntry) => void;
  /** Phase 15: the loaded session id — enables finalization. */
  sessionId?: string | null;
  finalizing?: boolean;
  /** Marks the session finalised (optionally confirming pending first). */
  onFinalize?: () => void;
}

const STATUS_OPTIONS: Array<{
  value: AttendanceStatus;
  label: string;
  icon: typeof CheckCircle2;
  activeClass: string;
}> = [
  {
    value: 'present',
    label: 'Present',
    icon: CheckCircle2,
    activeClass:
      'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  },
  {
    value: 'absent',
    label: 'Absent',
    icon: XCircle,
    activeClass:
      'border-red-500/40 bg-red-500/15 text-red-600 dark:text-red-400',
  },
  {
    value: 'late',
    label: 'Late',
    icon: Clock,
    activeClass:
      'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-400',
  },
];

export function RosterEditor({
  entries,
  canEdit,
  saving,
  onSave,
  onOpenHistory,
  sessionId,
  finalizing = false,
  onFinalize,
}: RosterEditorProps) {
  const [drafts, setDrafts] = useState<Record<string, AttendanceStatus>>({});
  const [seededFor, setSeededFor] = useState(entries);

  // Re-seed drafts whenever a fresh roster lands (initial load or the
  // post-save canonical refresh) so the UI mirrors the server truth.
  // Reset-during-render (React's recommended alternative to a
  // setState-in-effect) — no cascading render between commits.
  if (seededFor !== entries) {
    setSeededFor(entries);
    const seeded: Record<string, AttendanceStatus> = {};
    for (const item of entries) seeded[item.admissionId] = item.status;
    setDrafts(seeded);
  }

  const currentEntries = useMemo(
    () =>
      entries.map((item) => ({
        ...item,
        status: drafts[item.admissionId] ?? item.status,
      })),
    [entries, drafts],
  );
  const summary = useMemo(() => summarizeRoster(currentEntries), [currentEntries]);

  function setStatus(admissionId: string, status: AttendanceStatus) {
    setDrafts((prev) => ({ ...prev, [admissionId]: status }));
  }

  function markAll() {
    setDrafts(
      Object.fromEntries(
        markAllPresent(currentEntries).map((item) => [item.admissionId, item.status]),
      ),
    );
  }

  const disabled = !canEdit || saving;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="rounded-md border border-border px-2 py-1 text-muted-foreground">
            {summary.total} students
          </span>
          <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-emerald-600 dark:text-emerald-400">
            {summary.present} present
          </span>
          <span className="rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1 text-red-600 dark:text-red-400">
            {summary.absent} absent
          </span>
          <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-amber-600 dark:text-amber-400">
            {summary.late} late
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || entries.length === 0}
            onClick={markAll}
          >
            <CheckCheck className="size-4" /> Mark all present
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={disabled || entries.length === 0}
            onClick={() => void onSave(buildSavePayload(currentEntries))}
          >
            {saving ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Save className="size-4" />
            )}
            {saving ? 'Saving…' : 'Save attendance'}
          </Button>
          {canEdit && sessionId && onFinalize ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || finalizing || entries.length === 0}
              onClick={onFinalize}
              title="Confirm all Pending students as Present and finalise this session"
            >
              {finalizing ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <CheckCheck className="size-4" />
              )}
              Mark pending Present & finalise
            </Button>
          ) : null}
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Student</TableHead>
              <TableHead className="w-[300px] text-right">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {currentEntries.map((item) => (
              <TableRow key={item.admissionId}>
                <TableCell>
                  {onOpenHistory ? (
                    <button
                      type="button"
                      onClick={() => onOpenHistory(item)}
                      title="View attendance history"
                      className="rounded-sm text-left text-sm font-medium underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
                    >
                      {item.displayName}
                    </button>
                  ) : (
                    <p className="text-sm font-medium">{item.displayName}</p>
                  )}
                  <p className="text-xs text-muted-foreground">{item.subtitle}</p>
                  {item.pending ? (
                    <span className="mt-0.5 inline-flex items-center rounded-md border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[11px] font-medium text-sky-600 dark:text-sky-400">
                      Pending
                    </span>
                  ) : null}
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {STATUS_OPTIONS.map((option) => {
                      const active = item.status === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          aria-pressed={active}
                          disabled={disabled}
                          onClick={() => setStatus(item.admissionId, option.value)}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                            active
                              ? option.activeClass
                              : 'border-border text-muted-foreground hover:bg-muted',
                          )}
                        >
                          <option.icon className="size-3.5" />
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

