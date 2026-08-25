'use client';

// ============================================================
// Exams (/exams) - Phase 7 operational Exam & Results screen.
//
// Lists the account's exam events newest-date-first with a
// Create Exam sheet and an Open flow that launches marks entry.
// All reads/writes go through the account-scoped /api/exam-events
// endpoints (account derived server-side); this page only renders.
//
// Distinct from /coaching-catalog (the qualification-exam catalog).
// ============================================================

import { useCallback, useEffect, useState } from 'react';
import {
  ClipboardList,
  Loader2,
  Plus,
  RotateCcw,
  SearchX,
  TriangleAlert,
} from 'lucide-react';
import type { ExamEventRow } from '@/lib/exams/service';
import { formatAdmissionDate } from '@/lib/admissions/ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { cn } from '@/lib/utils';
import {
  CreateExamSheet,
  type BatchOption,
} from '@/components/exams/create-exam-sheet';
import { MarksEntrySheet } from '@/components/exams/marks-entry-sheet';

const EMPTY_STATE_HINT =
  'Create your first exam for a batch to start entering results.';

export default function ExamsPage() {
  const { canSendMessages } = useAuth();
  const canEdit = canSendMessages;

  const [exams, setExams] = useState<ExamEventRow[]>([]);
  const [batches, setBatches] = useState<BatchOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [openExamId, setOpenExamId] = useState<string | null>(null);

  const loadExams = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const resp = await fetch('/api/exam-events');
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(body?.error ?? `Could not load exams (HTTP ${resp.status})`);
      }
      setExams((body?.exams ?? []) as ExamEventRow[]);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : 'Could not load exams',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const loadBatches = useCallback(async () => {
    try {
      const resp = await fetch('/api/batches');
      const body = await resp.json().catch(() => null);
      if (resp.ok) {
        setBatches(
          ((body?.batches ?? []) as Array<Record<string, unknown>>).map((b) => ({
            id: String(b['id']),
            name: String(b['name']),
          })),
        );
      }
      // Batch options are a convenience; a failure here only disables
      // the dropdown - the create sheet surfaces it when submitted.
    } catch {
      setBatches([]);
    }
  }, []);

  useEffect(() => {
    void loadExams();
    void loadBatches();
  }, [loadExams, loadBatches]);

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-foreground">
            <ClipboardList className="size-6 text-primary" />
            Exams
          </h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Create batch exams, enter marks, and track results.
          </p>
        </div>
        {canEdit ? (
          <Button type="button" onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1.5 size-4" />
            Create exam
          </Button>
        ) : null}
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
          <Loader2 className="size-5 animate-spin" />
          Loading exams…
        </div>
      ) : loadError ? (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/5 p-4 sm:flex-row sm:items-center">
          <TriangleAlert className="size-5 shrink-0 text-red-500" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-red-600 dark:text-red-400">
              Could not load exams
            </p>
            <p className="mt-0.5 break-words text-xs text-muted-foreground">
              {loadError}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadExams()}
          >
            <RotateCcw className="size-4" /> Retry
          </Button>
        </div>
      ) : exams.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border py-16 text-center">
          <SearchX className="size-8 text-muted-foreground" />
          <p className="text-sm font-medium">No exams yet</p>
          <p className="max-w-[280px] text-xs text-muted-foreground">
            {EMPTY_STATE_HINT}
          </p>
        </div>
      ) : (
        <ul className="grid gap-2">
          {exams.map((exam) => (
            <li key={exam.id}>
              <button
                type="button"
                onClick={() => setOpenExamId(exam.id)}
                disabled={!canEdit}
                className={cn(
                  'flex w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-muted/50',
                  !canEdit && 'cursor-default',
                )}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{exam.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatAdmissionDate(exam.exam_date)}
                    {exam.batch?.name ? ` · ${exam.batch.name}` : ''}
                  </p>
                </div>
                <Badge
                  variant="outline"
                  className="shrink-0 border-border bg-muted text-muted-foreground"
                >
                  {exam.status}
                </Badge>
                <span className="shrink-0 text-xs font-medium text-primary">
                  {canEdit ? 'Open' : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Sheets — mounted outside the list so they can stack. */}
      <CreateExamSheet
        open={createOpen}
        onOpenChange={setCreateOpen}
        batches={batches}
        canEdit={canEdit}
        onCreated={() => void loadExams()}
      />
      <MarksEntrySheet
        open={openExamId != null}
        onOpenChange={(next) => {
          if (!next) setOpenExamId(null);
        }}
        examId={openExamId}
        canEdit={canEdit}
      />
    </div>
  );
}