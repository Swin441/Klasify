'use client';
import { apiFetch } from "@/lib/api-client";

// ============================================================
// CreateExamSheet - create one exam event (Phase 7).
//
// Fields: exam name, batch, date, and a dynamic subjects list
// (name + maximum marks). Client-side validation mirrors the server
// contract (>=1 subject, unique names, positive maximums) so a
// doomed request is never sent; the API remains the authority.
// ============================================================

import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type {
  CreateExamInput,
  ExamEventRow,
  ExamSubjectRow,
} from '@/lib/exams/service';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

const SELECT_CLASS =
  'h-9 rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60';

export interface BatchOption {
  id: string;
  name: string;
}

interface SubjectDraft {
  key: number;
  name: string;
  maxMarks: string;
}

interface CreateExamSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Account-scoped batch options loaded by the parent page. */
  batches: BatchOption[];
  /** False hides the form for viewer roles. */
  canEdit: boolean;
  /** Called with the created exam so the parent refreshes its list. */
  onCreated: (exam: ExamEventRow & { subjects: ExamSubjectRow[] }) => void;
}

let draftKey = 0;
function newSubject(): SubjectDraft {
  draftKey += 1;
  return { key: draftKey, name: '', maxMarks: '' };
}

export function CreateExamSheet({
  open,
  onOpenChange,
  batches,
  canEdit,
  onCreated,
}: CreateExamSheetProps) {
  const [name, setName] = useState('');
  const [batchId, setBatchId] = useState('');
  const [examDate, setExamDate] = useState('');
  const [subjects, setSubjects] = useState<SubjectDraft[]>([newSubject()]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Reset the form each time the sheet opens (prop-driven sync).
  useEffect(() => {
    if (!open) return;
    setName('');
    setBatchId(batches[0]?.id ?? '');
    setExamDate('');
    setSubjects([newSubject()]);
    setFormError(null);
    setSaving(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function validateBeforeSubmit(): string | null {
    if (name.trim() === '') return 'Enter the exam name';
    if (batchId === '') return 'Select a batch';
    if (examDate.trim() === '') return 'Pick the exam date';
    if (subjects.length === 0) return 'Add at least one subject';
    const seen = new Set<string>();
    for (const subject of subjects) {
      const trimmed = subject.name.trim();
      if (trimmed === '') return 'Every subject needs a name';
      if (seen.has(trimmed.toLowerCase())) {
        return `Duplicate subject: ${trimmed}`;
      }
      seen.add(trimmed.toLowerCase());
      const max = Number(subject.maxMarks);
      if (!Number.isFinite(max) || max <= 0) {
        return `Maximum marks for ${trimmed} must be a positive number`;
      }
    }
    return null;
  }

  async function handleSubmit() {
    if (saving) return;
    const clientError = validateBeforeSubmit();
    if (clientError) {
      setFormError(clientError);
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const body: CreateExamInput = {
        name: name.trim(),
        batch_id: batchId,
        exam_date: examDate,
        subjects: subjects.map((s) => ({
          name: s.name.trim(),
          maximum_marks: Number(s.maxMarks),
        })),
      };
      const resp = await apiFetch('/api/exam-events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const resBody = (await resp.json().catch(() => null)) as {
        exam?: ExamEventRow & { subjects: ExamSubjectRow[] };
        error?: string;
      } | null;
      if (!resp.ok || !resBody?.exam) {
        throw new Error(resBody?.error ?? `Could not save (HTTP ${resp.status})`);
      }
      toast.success('Exam created');
      onCreated(resBody.exam);
      onOpenChange(false);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Could not create the exam',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Create exam</SheetTitle>
        </SheetHeader>

        {canEdit ? (
          <div className="flex flex-1 flex-col gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="exam-name">Exam name *</Label>
              <Input
                id="exam-name"
                placeholder="Weekly Test 1"
                maxLength={200}
                value={name}
                disabled={saving}
                onChange={(event) => setName(event.target.value)}
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="grid gap-1.5">
                <Label htmlFor="exam-batch">Batch *</Label>
                <select
                  id="exam-batch"
                  className={SELECT_CLASS}
                  value={batchId}
                  disabled={saving || batches.length === 0}
                  onChange={(event) => setBatchId(event.target.value)}
                >
                  {batches.length === 0 ? (
                    <option value="">No batches yet</option>
                  ) : null}
                  {batches.map((batch) => (
                    <option key={batch.id} value={batch.id}>
                      {batch.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="exam-date">Exam date *</Label>
                <Input
                  id="exam-date"
                  type="date"
                  value={examDate}
                  disabled={saving}
                  onChange={(event) => setExamDate(event.target.value)}
                />
              </div>
            </div>

            {/* SUBJECTS */}
            <section className="grid gap-2 rounded-xl border border-border bg-card p-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-primary">
                  Subjects &amp; maximum marks
                </h3>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saving}
                  onClick={() => setSubjects((prev) => [...prev, newSubject()])}
                >
                  <Plus className="size-4" /> Add
                </Button>
              </div>

              {subjects.map((subject, index) => (
                <div
                  key={subject.key}
                  className="grid grid-cols-[1fr_88px_36px] items-end gap-2"
                >
                  <div className="grid gap-1">
                    {index === 0 ? (
                      <Label htmlFor={`subject-name-${subject.key}`}>
                        Subject
                      </Label>
                    ) : null}
                    <Input
                      id={`subject-name-${subject.key}`}
                      placeholder="English"
                      maxLength={200}
                      value={subject.name}
                      disabled={saving}
                      onChange={(event) =>
                        setSubjects((prev) =>
                          prev.map((item) =>
                            item.key === subject.key
                              ? { ...item, name: event.target.value }
                              : item,
                          ),
                        )
                      }
                    />
                  </div>
                  <div className="grid gap-1">
                    {index === 0 ? (
                      <Label htmlFor={`subject-max-${subject.key}`}>Max</Label>
                    ) : null}
                    <Input
                      id={`subject-max-${subject.key}`}
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      placeholder="100"
                      value={subject.maxMarks}
                      disabled={saving}
                      onChange={(event) =>
                        setSubjects((prev) =>
                          prev.map((item) =>
                            item.key === subject.key
                              ? { ...item, maxMarks: event.target.value }
                              : item,
                          ),
                        )
                      }
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${subject.name || 'subject'}`}
                    disabled={saving || subjects.length === 1}
                    onClick={() =>
                      setSubjects((prev) =>
                        prev.filter((item) => item.key !== subject.key),
                      )
                    }
                  >
                    <Trash2 className="size-4 text-muted-foreground" />
                  </Button>
                </div>
              ))}
            </section>

            {formError ? (
              <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                {formError}
              </p>
            ) : null}

            <Button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={saving}
              className="mt-auto"
            >
              {saving ? 'Creating…' : 'Create exam'}
            </Button>
          </div>
        ) : (
          <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            Your role is read-only — ask an admin or agent to create exams.
          </p>
        )}
      </SheetContent>
    </Sheet>
  );
}