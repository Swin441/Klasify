'use client';
import { apiFetch } from "@/lib/api-client";

// ============================================================
// Smart Follow-ups (/follow-up-queue) - Phase 10.
//
// The staff-visible operational queue automation creates work into:
// pending / completed / dismissed follow-ups per student with the
// trigger reason, created time and WhatsApp send outcome.
//
// Desktop renders a dense table; mobile renders cards (same
// responsive convention as the exams/attendance operations screens).
// All reads/writes go through the account-scoped /api/follow-up-queue
// endpoints; this page only renders. Distinct from the legacy CRM
// /follow-ups counsellor queue.
// ============================================================

import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ListChecks,
  Loader2,
  RotateCcw,
  SearchX,
  TriangleAlert,
  X,
} from 'lucide-react';
import Link from 'next/link';
import type { FollowUpQueueEntry } from '@/lib/smart-followups/service';
import {
  followUpStatusBadgeClass,
  followUpStatusLabel,
  formatQueueTimestamp,
  messageBadgeClass,
  messageStatusLabel,
  triggerLabel,
} from '@/lib/smart-followups/ui';
import type { QueueStatusFilter } from '@/lib/smart-followups/validation';
import { useAuth } from '@/hooks/use-auth';
import { Badge } from '@/components/ui/badge';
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
import { formatCurrency, DEFAULT_CURRENCY } from '@/lib/currency';

const FILTERS: Array<{ key: QueueStatusFilter; label: string }> = [
  { key: 'pending', label: 'Pending' },
  { key: 'completed', label: 'Completed' },
  { key: 'dismissed', label: 'Dismissed' },
  { key: 'all', label: 'All' },
];

/** Short human fragments for the structured trigger context. */
function contextFragments(
  entry: FollowUpQueueEntry,
  currency: string,
): string[] {
  const ctx = entry.context ?? {};
  const parts: string[] = [];
  if (typeof ctx['percentage'] === 'number') {
    const threshold =
      typeof ctx['threshold'] === 'number' ? ` (below ${ctx['threshold']}%)` : '';
    parts.push(`${ctx['percentage']}% attendance${threshold}`);
  }
  if (typeof ctx['outstanding'] === 'number' && ctx['outstanding'] > 0) {
    parts.push(
      `Outstanding ${formatCurrency(ctx['outstanding'], currency || DEFAULT_CURRENCY)}`,
    );
  }
  if (typeof ctx['session_date'] === 'string') {
    parts.push(`Session ${ctx['session_date']}`);
  }
  return parts;
}

export default function FollowUpQueuePage() {
  const { canSendMessages, defaultCurrency } = useAuth();
  const canEdit = canSendMessages;

  const [filter, setFilter] = useState<QueueStatusFilter>('pending');
  const [rows, setRows] = useState<FollowUpQueueEntry[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const resp = await fetch(`/api/follow-up-queue?status=${filter}&limit=200`);
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(body?.error ?? `Could not load follow-ups (HTTP ${resp.status})`);
      }
      setRows((body?.followUps ?? []) as FollowUpQueueEntry[]);
      setPendingCount(Number(body?.pendingCount ?? 0));
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : 'Could not load follow-ups',
      );
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(id: string, status: 'completed' | 'dismissed') {
    setBusyId(id);
    try {
      const resp = await apiFetch(`/api/follow-up-queue/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(body?.error ?? 'Could not update the follow-up');
      }
      await load();
    } catch (error) {
      console.error(error);
    } finally {
      setBusyId(null);
    }
  }

  function rowActions(entry: FollowUpQueueEntry) {
    if (!canEdit || entry.status !== 'pending') return null;
    const busy = busyId === entry.id;
    return (
      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void act(entry.id, 'completed')}
          title="Mark complete"
        >
          {busy ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Check className="size-3.5" />
          )}
          <span className="ml-1 hidden lg:inline">Complete</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => void act(entry.id, 'dismissed')}
          title="Dismiss"
        >
          <X className="size-3.5" />
          <span className="ml-1 hidden lg:inline">Dismiss</span>
        </Button>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-foreground">
            <ListChecks className="size-6 text-primary" />
            Smart Follow-ups
          </h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Operational follow-ups created by your automations.
          </p>
        </div>
        <Badge
          variant="outline"
          className="shrink-0 border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400"
        >
          {pendingCount} pending
        </Badge>
      </div>

      {/* Status filters */}
      <div className="mb-4 flex flex-wrap gap-1.5">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilter(f.key)}
            className={cn(
              'rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors',
              filter === f.key
                ? 'border-primary/40 bg-primary/10 text-primary'
                : 'border-border bg-card text-muted-foreground hover:bg-muted/60',
            )}
          >
            {f.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
          <Loader2 className="size-5 animate-spin" />
          Loading follow-ups…
        </div>
      ) : loadError ? (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/5 p-4 sm:flex-row sm:items-center">
          <TriangleAlert className="size-5 shrink-0 text-red-500" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-red-600 dark:text-red-400">
              Could not load the queue
            </p>
            <p className="mt-0.5 break-words text-xs text-muted-foreground">{loadError}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void load()}
          >
            <RotateCcw className="size-4" /> Retry
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border py-16 text-center">
          <SearchX className="size-8 text-muted-foreground" />
          <p className="text-sm font-medium">Nothing here</p>
          <p className="max-w-[320px] text-xs text-muted-foreground">
            Follow-ups appear automatically when a student is absent,
            attendance drops below the threshold, fees are outstanding,
            an admission is created or results are saved.
          </p>
        </div>
      ) : (
        <QueueRows rows={rows} currency={defaultCurrency} canEdit={canEdit} busyId={busyId} onAct={act} />
      )}

      <p className="mt-6 text-center text-xs text-muted-foreground">
        Configure how these are created in{' '}
        <Link href="/automation-settings" className="font-medium text-primary hover:underline">
          Automation settings
        </Link>
        .
      </p>
    </div>
  );
}

// ------------------------------------------------------------
// Rows — desktop table + mobile cards (responsive convention)
// ------------------------------------------------------------

function QueueRows({
  rows,
  currency,
  canEdit,
  busyId,
  onAct,
}: {
  rows: FollowUpQueueEntry[];
  currency: string;
  canEdit: boolean;
  busyId: string | null;
  onAct: (id: string, status: 'completed' | 'dismissed') => Promise<void>;
}) {
  function actions(entry: FollowUpQueueEntry) {
    if (!canEdit || entry.status !== 'pending') return null;
    const busy = busyId === entry.id;
    return (
      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void onAct(entry.id, 'completed')}
          title="Mark complete"
        >
          {busy ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Check className="size-3.5" />
          )}
          <span className="ml-1 hidden lg:inline">Complete</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => void onAct(entry.id, 'dismissed')}
          title="Dismiss"
        >
          <X className="size-3.5" />
          <span className="ml-1 hidden lg:inline">Dismiss</span>
        </Button>
      </div>
    );
  }

  const currencyToUse = currency || DEFAULT_CURRENCY;

  return (
    <>
      {/* Desktop table */}
      <div className="hidden md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Student</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>Created</TableHead>
              <TableHead>WhatsApp</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((entry) => {
              const fragments = contextFragments(entry, currencyToUse);
              return (
                <TableRow key={entry.id}>
                  <TableCell>
                    <p className="max-w-[180px] truncate text-sm font-medium">
                      {entry.studentName ?? 'Student'}
                    </p>
                    <p className="max-w-[180px] truncate text-xs text-muted-foreground">
                      {[entry.batchName, entry.courseName].filter(Boolean).join(' \u00b7 ') || '\u2014'}
                    </p>
                  </TableCell>
                  <TableCell className="max-w-[260px]">
                    <p className="truncate text-sm">{triggerLabel(entry.trigger_type)}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {fragments.join(' \u00b7 ') || entry.description || '\u2014'}
                    </p>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                    {formatQueueTimestamp(entry.created_at)}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={cn('shrink-0', messageBadgeClass(entry.message_status))}
                    >
                      {messageStatusLabel(entry.message_status)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={cn('shrink-0', followUpStatusBadgeClass(entry.status))}
                    >
                      {followUpStatusLabel(entry.status)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end">{actions(entry)}</div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {/* Mobile cards */}
      <ul className="grid gap-2 md:hidden">
        {rows.map((entry) => {
          const fragments = contextFragments(entry, currencyToUse);
          return (
            <li key={entry.id} className="rounded-xl border border-border bg-card px-4 py-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{entry.studentName ?? 'Student'}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {triggerLabel(entry.trigger_type)}
                  </p>
                </div>
                <Badge
                  variant="outline"
                  className={cn('shrink-0', followUpStatusBadgeClass(entry.status))}
                >
                  {followUpStatusLabel(entry.status)}
                </Badge>
              </div>
              <p className="mt-1 break-words text-xs text-muted-foreground">
                {fragments.join(' \u00b7 ') || entry.description || '\u2014'}
              </p>
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="truncate text-[11px] text-muted-foreground">
                  {formatQueueTimestamp(entry.created_at)} \u00b7{' '}
                  {messageStatusLabel(entry.message_status)}
                </span>
                {actions(entry)}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
