'use client';
import { apiFetch } from "@/lib/api-client";

// ============================================================
// MarksEntrySheet - open an exam and enter/edit its results.
//
// Data comes exclusively from GET /api/exam-events/[id]/roster,
// which merges the exam's batch students with any saved results and
// marks (so reopening an exam always reflects server truth). Drafts
// are held locally per student: absent toggle + one input per
// subject, with an auto-computed total column. Saving hands the full
// payload to PUT /api/exam-events/[id]/results; the response carries
// the authoritative rows which replace local saved-state.
//
// Desktop renders a table grid; small screens stack subject inputs
// per student card. Absent students get their inputs disabled and
// their totals cleared - matching the server contract that absent
// results carry no subject marks.
// ============================================================

import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, RotateCcw, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import type {
  ExamRoster,
  ExamRosterEntry,
  ExamSubjectRow,
} from '@/lib/exams/service';
import { formatMarkValue } from '@/lib/exams/ui';
import { formatAdmissionDate } from '@/lib/admissions/ui';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

interface MarksEntrySheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The exam event whose roster should be opened; null renders nothing. */
  examId: string | null;
  /** False for viewer roles — the API rejects their writes anyway. */
  canEdit: boolean;
}

interface StudentDraft {
  absent: boolean;
  marks: Record<string, string>;
}

function seedDrafts(roster: ExamRosterEntry[]): Record<string, StudentDraft> {
  const drafts: Record<string, StudentDraft> = {};
  for (const entry of roster) {
    const marks: Record<string, string> = {};
    for (const [subjectId, value] of Object.entries(entry.marks)) {
      marks[subjectId] = formatMarkValue(value);
    }
    drafts[entry.admission_id] = { absent: entry.absent, marks };
  }
  return drafts;
}

/** Per-input problem, or null when the entered mark is acceptable. */
function markIssue(
  value: string,
  maximumMarks: number,
): 'invalid' | 'over' | null {
  if (value.trim() === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 'invalid';
  if (n > maximumMarks) return 'over';
  return null;
}

export function MarksEntrySheet({
  open,
  onOpenChange,
  examId,
  canEdit,
}: MarksEntrySheetProps) {
  const [rosterData, setRosterData] = useState<ExamRoster | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const [drafts, setDrafts] = useState<Record<string, StudentDraft>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const requestRef = useRef(0);

  async function loadRoster() {
    if (!examId) return;
    const requestId = ++requestRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const resp = await fetch(
        `/api/exam-events/${encodeURIComponent(examId)}/roster`,
      );
      const body = (await resp.json().catch(() => null)) as
        | (ExamRoster & { error?: string })
        | null;
      if (requestRef.current !== requestId) return;
      if (!resp.ok || !body?.exam) {
        throw new Error(body?.error ?? `Could not load (HTTP ${resp.status})`);
      }
      setRosterData({ exam: body.exam, subjects: body.subjects, roster: body.roster });
      setDrafts(seedDrafts(body.roster));
      setSaveError(null);
    } catch (err) {
      if (requestRef.current !== requestId) return;
      setLoadError(
        err instanceof Error ? err.message : 'Could not load the exam roster',
      );
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }

  useEffect(() => {
    setRosterData(null);
    setDrafts({});
    setLoadError(null);
    setSaveError(null);
    if (!open || !examId) {
      setLoading(false);
      return;
    }
    void loadRoster();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, examId, retryNonce]);

  const subjects: ExamSubjectRow[] = useMemo(
    () => rosterData?.subjects ?? [],
    [rosterData],
  );
  const totalMaximum = useMemo(
    () => subjects.reduce((sum, s) => sum + s.maximum_marks, 0),
    [subjects],
  );

  function draftFor(admissionId: string): StudentDraft {
    return drafts[admissionId] ?? { absent: false, marks: {} };
  }

  function setAbsent(admissionId: string, absent: boolean) {
    setDrafts((prev) => ({
      ...prev,
      [admissionId]: { ...(prev[admissionId] ?? { marks: {} }), absent },
    }));
  }

  function setMark(admissionId: string, subjectId: string, value: string) {
    const current = drafts[admissionId] ?? { absent: false, marks: {} };
    setDrafts((prev) => ({
      ...prev,
      [admissionId]: {
        ...current,
        marks: { ...current.marks, [subjectId]: value },
      },
    }));
  }

  /** Draft total for the Total column; null while any mark is missing. */
  function draftTotal(entry: ExamRosterEntry): number | null {
    if (draftFor(entry.admission_id).absent) return null;
    let sum = 0;
    for (const subject of subjects) {
      const raw = draftFor(entry.admission_id).marks[subject.id]?.trim() ?? '';
      if (raw === '') return null;
      const n = Number(raw);
      if (!Number.isFinite(n)) return null;
      sum += n;
    }
    return Math.round(sum * 100) / 100;
  }

  /** Full-payload check mirroring the server rules before submitting. */
  function validateDrafts(): string | null {
    for (const entry of rosterData?.roster ?? []) {
      if (draftFor(entry.admission_id).absent) continue;
      for (const subject of subjects) {
        const raw = draftFor(entry.admission_id).marks[subject.id]?.trim() ?? '';
        if (raw === '') {
          return `${entry.student_name ?? 'A student'} is missing marks for ${subject.name}`;
        }
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0) {
          return `${subject.name} marks for ${entry.student_name ?? 'a student'} must be a number of zero or more`;
        }
        if (n > subject.maximum_marks) {
          return `${subject.name} marks for ${entry.student_name ?? 'a student'} cannot exceed ${formatMarkValue(subject.maximum_marks)}`;
        }
      }
    }
    return null;
  }

  async function handleSave() {
    if (!rosterData || !examId || saving) return;
    const clientError = validateDrafts();
    if (clientError) {
      setSaveError(clientError);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const results = rosterData.roster.map((entry) => {
        const draft = draftFor(entry.admission_id);
        if (draft.absent) {
          return { admission_id: entry.admission_id, absent: true };
        }
        const marks: Record<string, number> = {};
        for (const subject of subjects) {
          marks[subject.id] = Number(draft.marks[subject.id]);
        }
        return {
          admission_id: entry.admission_id,
          absent: false,
          marks,
        };
      });
      const resp = await apiFetch(
        `/api/exam-events/${encodeURIComponent(examId)}/results`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ results }),
        },
      );
      const body = (await resp.json().catch(() => null)) as {
        saved_count?: number;
        error?: string;
      } | null;
      if (!resp.ok || !body?.saved_count) {
        throw new Error(body?.error ?? `Could not save (HTTP ${resp.status})`);
      }
      toast.success(`Results saved for ${body.saved_count} students`);
      // Canonical refresh so saved-state mirrors the server exactly.
      await loadRoster();
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Could not save the results',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle>{rosterData?.exam.name ?? 'Exam results'}</SheetTitle>
          {rosterData ? (
            <p className="text-sm text-muted-foreground">
              {formatAdmissionDate(rosterData.exam.exam_date)}
              {rosterData.exam.batch?.name
                ? ` · ${rosterData.exam.batch.name}`
                : ''}{' '}
              · Max {formatMarkValue(totalMaximum)} ·{' '}
              {rosterData.roster.length} students
            </p>
          ) : null}
        </SheetHeader>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
            <Loader2 className="size-5 animate-spin" />
            Loading roster…
          </div>
        ) : loadError ? (
          <div className="flex flex-col items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/5 p-3 sm:flex-row sm:items-center">
            <TriangleAlert className="size-5 shrink-0 text-red-500" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-red-600 dark:text-red-400">
                Could not open this exam
              </p>
              <p className="mt-0.5 break-words text-xs text-muted-foreground">
                {loadError}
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
        ) : rosterData && rosterData.roster.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
            This batch has no students yet — add admissions first.
          </p>
        ) : rosterData ? (
          <>
            {/* DESKTOP TABLE */}
            <div className="hidden overflow-hidden rounded-lg border border-border md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Student</TableHead>
                    {subjects.map((subject) => (
                      <TableHead key={subject.id} className="w-[110px]">
                        {subject.name}
                        <span className="block text-[10px] font-normal text-muted-foreground">
                          max {formatMarkValue(subject.maximum_marks)}
                        </span>
                      </TableHead>
                    ))}
                    <TableHead className="w-[90px] text-right">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rosterData.roster.map((entry) => {
                    const draft = draftFor(entry.admission_id);
                    const total = draftTotal(entry);
                    return (
                      <TableRow key={entry.admission_id}>
                        <TableCell>
                          <p className="text-sm font-medium">
                            {entry.student_name ?? 'Student'}
                          </p>
                          <button
                            type="button"
                            aria-pressed={draft.absent}
                            disabled={!canEdit || saving}
                            onClick={() =>
                              setAbsent(entry.admission_id, !draft.absent)
                            }
                            className={cn(
                              'mt-0.5 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                              draft.absent
                                ? 'border-red-500/40 bg-red-500/15 text-red-600 dark:text-red-400'
                                : 'border-border text-muted-foreground hover:bg-muted',
                            )}
                          >
                            {draft.absent ? 'Absent' : 'Present'}
                          </button>
                        </TableCell>
                        {subjects.map((subject) => {
                          const issue = markIssue(
                            draft.marks[subject.id] ?? '',
                            subject.maximum_marks,
                          );
                          return (
                            <TableCell key={subject.id}>
                              <Input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="any"
                                aria-label={`${subject.name} marks for ${entry.student_name ?? 'student'}`}
                                placeholder="—"
                                value={draft.marks[subject.id] ?? ''}
                                disabled={!canEdit || saving || draft.absent}
                                onChange={(event) =>
                                  setMark(
                                    entry.admission_id,
                                    subject.id,
                                    event.target.value,
                                  )
                                }
                                aria-invalid={issue != null}
                                className={cn('h-8', issue && 'border-red-500/60')}
                              />
                            </TableCell>
                          );
                        })}
                        <TableCell className="text-right">
                          {draft.absent ? (
                            <span className="text-xs font-medium text-red-500">
                              Absent
                            </span>
                          ) : total == null ? (
                            <span className="text-xs text-muted-foreground">…</span>
                          ) : (
                            <span className="text-sm font-semibold">
                              {formatMarkValue(total)}
                              <span className="text-xs font-normal text-muted-foreground">
                                /{formatMarkValue(totalMaximum)}
                              </span>
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            {/* MOBILE STACKED CARDS */}
            <div className="grid gap-3 md:hidden">
              {rosterData.roster.map((entry) => {
                const draft = draftFor(entry.admission_id);
                const total = draftTotal(entry);
                return (
                  <div
                    key={entry.admission_id}
                    className="rounded-xl border border-border bg-card p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-medium">
                        {entry.student_name ?? 'Student'}
                      </p>
                      <button
                        type="button"
                        aria-pressed={draft.absent}
                        disabled={!canEdit || saving}
                        onClick={() =>
                          setAbsent(entry.admission_id, !draft.absent)
                        }
                        className={cn(
                          'inline-flex items-center rounded-md border px-2 py-1 text-[10px] font-medium uppercase tracking-wider transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                          draft.absent
                            ? 'border-red-500/40 bg-red-500/15 text-red-600 dark:text-red-400'
                            : 'border-border text-muted-foreground hover:bg-muted',
                        )}
                      >
                        {draft.absent ? 'Absent' : 'Present'}
                      </button>
                    </div>
                    {draft.absent ? (
                      <p className="mt-1 text-xs font-medium text-red-500">
                        Absent — no subject marks recorded.
                      </p>
                    ) : (
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        {subjects.map((subject) => {
                          const issue = markIssue(
                            draft.marks[subject.id] ?? '',
                            subject.maximum_marks,
                          );
                          return (
                            <div key={subject.id} className="grid gap-1">
                              <Label
                                htmlFor={`m-${entry.admission_id}-${subject.id}`}
                                className="text-[11px] text-muted-foreground"
                              >
                                {subject.name} (max{' '}
                                {formatMarkValue(subject.maximum_marks)})
                              </Label>
                              <Input
                                id={`m-${entry.admission_id}-${subject.id}`}
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="any"
                                value={draft.marks[subject.id] ?? ''}
                                disabled={!canEdit || saving || draft.absent}
                                onChange={(event) =>
                                  setMark(
                                    entry.admission_id,
                                    subject.id,
                                    event.target.value,
                                  )
                                }
                                aria-invalid={issue != null}
                                className={cn('h-8', issue && 'border-red-500/60')}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {!draft.absent && total != null ? (
                      <p className="mt-2 text-xs text-muted-foreground">
                        Total {formatMarkValue(total)} /{' '}
                        {formatMarkValue(totalMaximum)}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {/* SAVE BAR */}
            {canEdit ? (
              <div className="sticky bottom-0 flex flex-col gap-2 border-t border-border bg-background/95 pt-3 pb-1">
                {saveError ? (
                  <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                    {saveError}
                  </p>
                ) : null}
                <Button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={saving}
                >
                  {saving ? 'Saving…' : 'Save results'}
                </Button>
              </div>
            ) : (
              <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                Your role is read-only — ask an admin or agent to enter marks.
              </p>
            )}
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}