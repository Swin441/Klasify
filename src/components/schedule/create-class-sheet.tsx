'use client';
import { apiFetch } from "@/lib/api-client";

// ============================================================
// CreateClassSheet - create or edit one scheduled class (Phase 14).
// Generic by design: Course -> Batch -> Class, no exam involved.
// Client-side checks mirror the server contract so a doomed request
// is never sent; the schedule API remains the authority.
// ============================================================

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { ScheduleClassInput, ScheduledClassRow } from '@/lib/schedule/types';
import { validateTimeRange } from '@/lib/schedule/validation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';

const SELECT_CLASS =
  'h-9 rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60';

export interface ScheduleBatchOption {
  id: string;
  name: string;
}

interface CreateClassSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  batches: ScheduleBatchOption[];
  /** Called with the created (or updated) class after a successful save. */
  onSaved: (cls: ScheduledClassRow) => void;
  /** When set, the sheet edits this class instead of creating one. */
  editClass?: ScheduledClassRow | null;
}

const EMPTY_FORM = {
  batchId: '',
  classDate: '',
  startTime: '',
  endTime: '',
  title: '',
  subject: '',
  topic: '',
  instructor: '',
  location: '',
  notes: '',
};

export function CreateClassSheet({
  open,
  onOpenChange,
  batches,
  onSaved,
  editClass = null,
}: CreateClassSheetProps) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Pre-fill from the edited class, or reset, whenever the sheet opens.
  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setForm(
      editClass
        ? {
            batchId: editClass.batch_id,
            classDate: editClass.class_date,
            startTime: editClass.start_time,
            endTime: editClass.end_time,
            title: editClass.title ?? '',
            subject: editClass.subject ?? '',
            topic: editClass.topic ?? '',
            instructor: editClass.instructor ?? '',
            location: editClass.location ?? '',
            notes: editClass.notes ?? '',
          }
        : EMPTY_FORM,
    );
  }, [open, editClass]);

  const set = (key: keyof typeof EMPTY_FORM) => (value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  async function handleSubmit() {
    if (saving) return;
    const clientError =
      !form.batchId
        ? 'Select a batch'
        : !form.classDate
          ? 'Choose a date'
          : !form.startTime || !form.endTime
            ? 'Choose start and end times'
            : validateTimeRange(form.startTime, form.endTime);
    if (clientError) {
      setFormError(clientError);
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const payload: ScheduleClassInput = {
        batch_id: form.batchId,
        class_date: form.classDate,
        start_time: form.startTime,
        end_time: form.endTime,
        title: form.title.trim(),
        subject: form.subject.trim(),
        topic: form.topic.trim(),
        instructor: form.instructor.trim(),
        location: form.location.trim(),
        notes: form.notes.trim(),
      };
      const resp = editClass
        ? await apiFetch(`/api/schedule/${encodeURIComponent(editClass.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
        : await apiFetch('/api/schedule', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
      const body = (await resp.json().catch(() => null)) as
        | { scheduledClass?: ScheduledClassRow; error?: string }
        | null;
      if (!resp.ok || !body?.scheduledClass) {
        throw new Error(body?.error ?? `Could not save (HTTP ${resp.status})`);
      }
      toast.success(editClass ? 'Class updated' : 'Class scheduled');
      onSaved(body.scheduledClass);
      onOpenChange(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not save the class');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{editClass ? 'Edit class' : 'Schedule a class'}</SheetTitle>
        </SheetHeader>
        <div className="flex flex-1 flex-col gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="class-batch">Batch *</Label>
            <select
              id="class-batch"
              className={SELECT_CLASS}
              value={form.batchId}
              disabled={saving || batches.length === 0}
              onChange={(event) => set('batchId')(event.target.value)}
            >
              {batches.length === 0 ? <option value="">No batches yet</option> : null}
              {!form.batchId && batches.length > 0 ? (
                <option value="">Select a batch</option>
              ) : null}
              {batches.map((batch) => (
                <option key={batch.id} value={batch.id}>
                  {batch.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="class-date">Date *</Label>
            <Input
              id="class-date"
              type="date"
              value={form.classDate}
              disabled={saving}
              onChange={(event) => set('classDate')(event.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="grid gap-1.5">
              <Label htmlFor="class-start">Start time *</Label>
              <Input
                id="class-start"
                type="time"
                value={form.startTime}
                disabled={saving}
                onChange={(event) => set('startTime')(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="class-end">End time *</Label>
              <Input
                id="class-end"
                type="time"
                value={form.endTime}
                disabled={saving}
                onChange={(event) => set('endTime')(event.target.value)}
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="class-title">Title</Label>
            <Input
              id="class-title"
              placeholder="e.g. Orientation session"
              maxLength={200}
              value={form.title}
              disabled={saving}
              onChange={(event) => set('title')(event.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="grid gap-1.5">
              <Label htmlFor="class-subject">Subject</Label>
              <Input
                id="class-subject"
                placeholder="Mathematics"
                maxLength={200}
                value={form.subject}
                disabled={saving}
                onChange={(event) => set('subject')(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="class-topic">Topic</Label>
              <Input
                id="class-topic"
                placeholder="Quadratic Equations"
                maxLength={200}
                value={form.topic}
                disabled={saving}
                onChange={(event) => set('topic')(event.target.value)}
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="class-instructor">Teacher</Label>
            <Input
              id="class-instructor"
              placeholder="Who is teaching"
              maxLength={200}
              value={form.instructor}
              disabled={saving}
              onChange={(event) => set('instructor')(event.target.value)}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="class-location">Room / location</Label>
            <Input
              id="class-location"
              placeholder="e.g. Room 2 · Online"
              maxLength={200}
              value={form.location}
              disabled={saving}
              onChange={(event) => set('location')(event.target.value)}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="class-notes">Notes</Label>
            <textarea
              id="class-notes"
              rows={3}
              maxLength={2000}
              className="rounded-lg border border-border bg-muted px-2.5 py-2 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60"
              value={form.notes}
              disabled={saving}
              onChange={(event) => set('notes')(event.target.value)}
            />
          </div>

          {formError ? (
            <p className="rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-600 dark:text-red-400">
              {formError}
            </p>
          ) : null}

          <div className="mt-1 flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={saving}
            >
              {saving ? 'Saving…' : editClass ? 'Save changes' : 'Schedule class'}
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}