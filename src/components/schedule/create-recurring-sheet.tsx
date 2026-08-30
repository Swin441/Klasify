'use client';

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
};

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
      };
      const resp = await fetch('/api/schedule/recurring', {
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
        {/* RECUR_BODY_MARKER */}
      </SheetContent>
    </Sheet>
  );
}
