'use client';
import { apiFetch } from "@/lib/api-client";

// Edit Admission sheet — PATCH /api/admissions/[id] with only the
// fields the user actually changed. The server re-validates course/
// batch/counsellor account membership and fee consistency; this form
// mirrors the Exam → Course → Batch cascade from DealForm so an
// inconsistent combination is never submitted.
//
// Fields follow what AdmissionUpdateInput permits: course_id,
// batch_id, admission_date, total_fee, counsellor_id, notes.
// amount_paid/payment_* belong to the payment flow, and the one-way
// status transition (cancel) lives in the detail sheet.

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Pencil } from 'lucide-react';
import type { AccountMember } from '@/types';
import type { AdmissionDetailRow } from '@/lib/admissions/service';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

interface CourseOption {
  id: string;
  name: string;
}
interface BatchOption {
  id: string;
  name: string;
  course_id: string;
}

interface EditAdmissionSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The admission being edited; null renders nothing. */
  admission: AdmissionDetailRow | null;
  canEdit: boolean;
  /** Receives the updated admission row after a successful save. */
  onSaved: (admission: AdmissionDetailRow) => void;
}

// Shared styling for native selects — matches DealForm's selects.
const SELECT_CLASS =
  'h-9 w-full rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60';

export function EditAdmissionSheet({
  open,
  onOpenChange,
  admission,
  canEdit,
  onSaved,
}: EditAdmissionSheetProps) {
  const [courseId, setCourseId] = useState('');
  const [batchId, setBatchId] = useState('');
  const [admissionDate, setAdmissionDate] = useState('');
  const [counsellorId, setCounsellorId] = useState('');
  const [totalFee, setTotalFee] = useState('');
  const [notes, setNotes] = useState('');

  const [courses, setCourses] = useState<CourseOption[]>([]);
  const [batches, setBatches] = useState<BatchOption[]>([]);
  const [members, setMembers] = useState<AccountMember[]>([]);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  // Hydrate the form from the admission each time the sheet opens.
  useEffect(() => {
    if (!open || !admission) return;
    setCourseId(admission.course_id ?? '');
    setBatchId(admission.batch_id ?? '');
    setAdmissionDate(admission.admission_date ?? '');
    setCounsellorId(admission.counsellor_id ?? '');
    setTotalFee(
      admission.total_fee == null ? '' : String(Number(admission.total_fee)),
    );
    setNotes(admission.notes ?? '');
    setServerError(null);
    setSaving(false);
  }, [open, admission]);

  // Supporting data for the selects — account-scoped catalog APIs.
  const loadOptions = useCallback(async () => {
    try {
      const [coursesResp, batchesResp, membersResp] = await Promise.all([
        fetch('/api/courses'),
        fetch('/api/batches'),
        fetch('/api/account/members'),
      ]);
      const coursesBody = await coursesResp.json().catch(() => null);
      const batchesBody = await batchesResp.json().catch(() => null);
      const membersBody = await membersResp.json().catch(() => null);
      setCourses((coursesBody?.courses ?? []) as CourseOption[]);
      setBatches((batchesBody?.batches ?? []) as BatchOption[]);
      setMembers((membersBody?.members ?? []) as AccountMember[]);
    } catch {
      // Selects stay empty; the server re-validates any submitted ids
      // so a failed options load degrades to "cannot change course".
    }
  }, []);

  useEffect(() => {
    if (open) void loadOptions();
  }, [open, loadOptions]);

  // Changing the course clears the batch so an inconsistent pair is
  // never submitted (the server asserts batch ∈ course regardless).
  function handleCourseChange(next: string) {
    setCourseId(next);
    setBatchId('');
  }

  const batchChoices = courseId
    ? batches.filter((batch) => batch.course_id === courseId)
    : batches;

  async function handleSave() {
    if (!admission || saving) return;
    const feeNumber = Number(totalFee);
    if (totalFee.trim() === '' || !Number.isFinite(feeNumber) || feeNumber < 0) {
      setServerError('Total fee must be zero or greater');
      return;
    }

    // Only send changed fields — PATCH merges omitted fields server-side.
    const payload: Record<string, unknown> = {};
    if ((admission.course_id ?? '') !== courseId) {
      payload.course_id = courseId || null;
    }
    if ((admission.batch_id ?? '') !== batchId) {
      payload.batch_id = batchId || null;
    }
    if (admission.admission_date !== admissionDate && admissionDate) {
      payload.admission_date = admissionDate;
    }
    if ((admission.counsellor_id ?? '') !== counsellorId) {
      payload.counsellor_id = counsellorId || null;
    }
    if (Number(admission.total_fee) !== feeNumber) {
      payload.total_fee = feeNumber;
    }
    if ((admission.notes ?? '') !== notes) {
      payload.notes = notes || null;
    }

    if (Object.keys(payload).length === 0) {
      onOpenChange(false);
      return;
    }

    setSaving(true);
    setServerError(null);
    try {
      const resp = await apiFetch(`/api/admissions/${admission.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(
          body?.error ?? `Could not save changes (HTTP ${resp.status})`,
        );
      }
      toast.success('Admission updated');
      onSaved(body.admission as AdmissionDetailRow);
      onOpenChange(false);
    } catch (error) {
      setServerError(
        error instanceof Error ? error.message : 'Could not save changes',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="sm:max-w-md" aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Pencil className="size-4 text-primary" />
            Edit admission
          </SheetTitle>
          {admission?.contact ? (
            <p className="text-sm text-muted-foreground">
              {admission.contact.name || admission.contact.phone}
            </p>
          ) : null}
        </SheetHeader>

        {admission ? (
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="edit-course">Course</Label>
                <select
                  id="edit-course"
                  className={SELECT_CLASS}
                  value={courseId}
                  disabled={!canEdit || saving}
                  onChange={(event) => handleCourseChange(event.target.value)}
                >
                  <option value="">No course</option>
                  {courses.map((course) => (
                    <option key={course.id} value={course.id}>
                      {course.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="edit-batch">Batch</Label>
                <select
                  id="edit-batch"
                  className={SELECT_CLASS}
                  value={batchId}
                  disabled={!canEdit || saving || !courseId}
                  onChange={(event) => setBatchId(event.target.value)}
                >
                  <option value="">No batch</option>
                  {batchChoices.map((batch) => (
                    <option key={batch.id} value={batch.id}>
                      {batch.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="edit-date">Admission date</Label>
                <Input
                  id="edit-date"
                  type="date"
                  value={admissionDate}
                  disabled={!canEdit || saving}
                  onChange={(event) => setAdmissionDate(event.target.value)}
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="edit-fee">Total fee</Label>
                <Input
                  id="edit-fee"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  value={totalFee}
                  disabled={!canEdit || saving}
                  onChange={(event) => setTotalFee(event.target.value)}
                />
              </div>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="edit-counsellor">Counsellor</Label>
              <select
                id="edit-counsellor"
                className={SELECT_CLASS}
                value={counsellorId}
                disabled={!canEdit || saving}
                onChange={(event) => setCounsellorId(event.target.value)}
              >
                <option value="">Unassigned</option>
                {members.map((member) => (
                  <option key={member.user_id} value={member.user_id}>
                    {member.full_name || member.email}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="edit-notes">Notes</Label>
              <textarea
                id="edit-notes"
                rows={4}
                maxLength={5000}
                placeholder="Internal notes about this admission…"
                className="w-full rounded-lg border border-border bg-muted px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60"
                value={notes}
                disabled={!canEdit || saving}
                onChange={(event) => setNotes(event.target.value)}
              />
            </div>

            {serverError ? (
              <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                {serverError}
              </p>
            ) : null}

            <div className="mt-auto flex gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                onClick={() => onOpenChange(false)}
                disabled={saving}
              >
                Cancel
              </Button>
              <Button
                type="button"
                className="flex-1"
                onClick={() => void handleSave()}
                disabled={!canEdit || saving}
              >
                {saving ? 'Saving…' : 'Save changes'}
              </Button>
            </div>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
