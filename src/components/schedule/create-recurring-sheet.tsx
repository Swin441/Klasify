'use client';
import { apiFetch } from "@/lib/api-client";

// ============================================================
// CreateRecurringSheet - simple weekly recurring timetable
// (Phase 14). Expands into concrete scheduled class records for a
// bounded date range on the server; the server is authoritative for
// the generated count and enforces the hard cap, so the live preview
// here is only a convenience. Generic: no exam required.
// ============================================================

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { RecurringScheduleInput, Weekday } from '@/lib/schedule/types';
import {
  countRecurringOccurrences,
  validateRecurringCap,
  validateTimeRange,
} from '@/lib/schedule/validation';
import { formatTime, weekdayShortLabel } from '@/lib/schedule/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import type { ScheduleBatchOption } from './create-class-sheet';

interface CreateRecurringSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  batches: ScheduleBatchOption[];
  /** Called with the number of classes the server created. */
  onCreated: (created: number) => void;
}

const ALL_WEEKDAYS: readonly Weekday[] = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];

const EMPTY_FORM = {
  batchId: '',
  startTime: '',
  endTime: '',
  startDate: '',
  endDate: '',
  title: '',
  subject: '',
  topic: '',
  instructor: '',
  location: '',
};

const SELECT_CLASS =
  'h-9 rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60';

export function CreateRecurringSheet({
  open,
  onOpenChange,
  batches,
  onCreated,
}: CreateRecurringSheetProps) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [weekdays, setWeekdays] = useState<Weekday[]>([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Reset whenever the sheet opens.
  useEffect(() => {
    if (!open) return;
    setForm(EMPTY_FORM);
    setWeekdays([]);
    setFormError(null);
  }, [open]);

  const set = (key: keyof typeof EMPTY_FORM) => (value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const toggleWeekday = (day: Weekday) =>
    setWeekdays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day],
    );

  // Live human-readable preview of what the server will generate.
  // Pure client computation; the server recount stays authoritative.
  const preview = useMemo(() => {
    const ready =
      !!form.startDate &&
      !!form.endDate &&
      !!form.startTime &&
      !!form.endTime &&
      weekdays.length > 0;
    if (!ready) return null;
    if (form.endDate < form.startDate) return null;
    if (validateTimeRange(form.startTime, form.endTime)) return null;
    const count = countRecurringOccurrences(
      form.startDate,
      form.endDate,
      weekdays,
    );
    if (count <= 0) return null;
    return {
      count,
      days: weekdays.map(weekdayShortLabel).join(', '),
      range: `${form.startDate} to ${form.endDate}`,
      time: `${formatTime(form.startTime)} – ${formatTime(form.endTime)}`,
      // Mirrors the server cap so a doomed request is never sent.
      capError: validateRecurringCap(count),
    };
  }, [form.startDate, form.endDate, form.startTime, form.endTime, weekdays]);

  async function handleSubmit() {
    if (saving) return;
    const clientError =
      !form.batchId
        ? 'Select a batch'
        : weekdays.length === 0
          ? 'Pick at least one weekday'
          : !form.startTime || !form.endTime
            ? 'Choose start and end times'
            : validateTimeRange(form.startTime, form.endTime) ||
              (!form.startDate
                ? 'Choose a start date'
                : !form.endDate
                  ? 'Choose an end date'
                  : form.endDate < form.startDate
                    ? 'End date must be on or after the start date'
                    : null);
    if (clientError) {
      setFormError(clientError);
      return;
    }
    // Mirror the server's hard cap before sending - same pure counter,
    // so a doomed request never leaves the client.
    const capErr = validateRecurringCap(
      countRecurringOccurrences(form.startDate, form.endDate, weekdays),
    );
    if (capErr) {
      setFormError(capErr);
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const payload: RecurringScheduleInput = {
        batch_id: form.batchId,
        weekdays: [...weekdays],
        start_time: form.startTime,
        end_time: form.endTime,
        start_date: form.startDate,
        end_date: form.endDate,
        title: form.title.trim() || undefined,
        subject: form.subject.trim() || undefined,
        topic: form.topic.trim() || undefined,
        instructor: form.instructor.trim() || undefined,
        location: form.location.trim() || undefined,
      };
      const resp = await apiFetch('/api/schedule/recurring', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await resp.json().catch(() => null)) as
        | { created?: number; error?: string }
        | null;
      if (!resp.ok || typeof body?.created !== 'number') {
        throw new Error(body?.error ?? `Could not save (HTTP ${resp.status})`);
      }
      toast.success(`Scheduled ${body.created} classes`);
      onCreated(body.created);
      onOpenChange(false);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Could not create the schedule',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Create recurring schedule</SheetTitle>
        </SheetHeader>
        {/* Form */}
        <div className="flex flex-1 flex-col gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="recur-batch">Batch *</Label>
            <select
              id="recur-batch"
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
            <Label>Repeat on *</Label>
            <div className="grid grid-cols-7 gap-1">
              {ALL_WEEKDAYS.map((day) => (
                <button
                  key={day}
                  type="button"
                  aria-pressed={weekdays.includes(day)}
                  disabled={saving}
                  onClick={() => toggleWeekday(day)}
                  className={cn(
                    'rounded-md border px-1 py-1.5 text-[11px] font-medium transition-colors',
                    weekdays.includes(day)
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border text-muted-foreground hover:text-foreground',
                  )}
                >
                  {weekdayShortLabel(day)}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="grid gap-1.5">
              <Label htmlFor="recur-start-date">From *</Label>
              <Input
                id="recur-start-date"
                type="date"
                value={form.startDate}
                disabled={saving}
                onChange={(event) => set('startDate')(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="recur-end-date">To *</Label>
              <Input
                id="recur-end-date"
                type="date"
                value={form.endDate}
                disabled={saving}
                onChange={(event) => set('endDate')(event.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="grid gap-1.5">
              <Label htmlFor="recur-start">Start time *</Label>
              <Input
                id="recur-start"
                type="time"
                value={form.startTime}
                disabled={saving}
                onChange={(event) => set('startTime')(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="recur-end">End time *</Label>
              <Input
                id="recur-end"
                type="time"
                value={form.endTime}
                disabled={saving}
                onChange={(event) => set('endTime')(event.target.value)}
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="recur-title">Title</Label>
            <Input
              id="recur-title"
              placeholder="e.g. Evening batch"
              maxLength={200}
              value={form.title}
              disabled={saving}
              onChange={(event) => set('title')(event.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="grid gap-1.5">
              <Label htmlFor="recur-subject">Subject</Label>
              <Input
                id="recur-subject"
                placeholder="Mathematics"
                maxLength={200}
                value={form.subject}
                disabled={saving}
                onChange={(event) => set('subject')(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="recur-topic">Topic</Label>
              <Input
                id="recur-topic"
                placeholder="Algebra"
                maxLength={200}
                value={form.topic}
                disabled={saving}
                onChange={(event) => set('topic')(event.target.value)}
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="recur-instructor">Teacher</Label>
            <Input
              id="recur-instructor"
              placeholder="Who is teaching"
              maxLength={200}
              value={form.instructor}
              disabled={saving}
              onChange={(event) => set('instructor')(event.target.value)}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="recur-location">Room / location</Label>
            <Input
              id="recur-location"
              placeholder="e.g. Room 2 · Online"
              maxLength={200}
              value={form.location}
              disabled={saving}
              onChange={(event) => set('location')(event.target.value)}
            />
          </div>

          {preview ? (
            preview.capError ? (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
                {preview.capError}
              </p>
            ) : (
              <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                Will create{' '}
                <span className="font-semibold text-foreground">{preview.count}</span>{' '}
                classes · {preview.days} · {preview.time}
              </p>
            )
          ) : null}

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
              {saving ? 'Creating…' : 'Create schedule'}
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
