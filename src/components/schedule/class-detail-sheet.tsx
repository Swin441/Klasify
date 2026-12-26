'use client';
import { apiFetch } from "@/lib/api-client";

// ============================================================
// ClassDetailSheet - operational detail for one scheduled class
// (Phase 14). Primary action: Mark Attendance, which links the class
// to the existing attendance session for its batch+date (idempotent,
// server-side) and then deep-links into the existing /attendance
// register. Cancel is a status transition - never a delete.
// ============================================================

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  BookOpen,
  CalendarDays,
  ClipboardCheck,
  Clock,
  Layers,
  Loader2,
  MapPin,
  NotebookText,
  Pencil,
  TriangleAlert,
  UserRound,
  X,
} from 'lucide-react';
import type { ScheduledClassRow } from '@/lib/schedule/types';
import {
  dayHeading,
  durationLabel,
  formatTime,
  scheduleStatusBadgeClass,
  scheduleStatusLabel,
  shortDateLabel,
} from '@/lib/schedule/ui';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import {
  attendanceStateBadgeClass,
  attendanceStateForClass,
  attendanceStateLabel,
} from '@/lib/attendance-automation/ui';

interface ClassDetailSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The class to show; null closes the sheet. */
  cls: ScheduledClassRow | null;
  canEdit: boolean;
  /** Opens the edit sheet (CreateClassSheet in edit mode). */
  onEdit: (cls: ScheduledClassRow) => void;
  /** Called after a successful cancel so the list can refresh. */
  onChanged: (cls: ScheduledClassRow) => void;
}

function Field({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Clock;
  label: string;
  value: string | null;
}) {
  if (!value) return null;
  return (
    <div className="flex items-start gap-2">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
          {label}
        </p>
        <p className="break-words text-sm text-foreground">{value}</p>
      </div>
    </div>
  );
}

export function ClassDetailSheet({
  open,
  onOpenChange,
  cls,
  canEdit,
  onEdit,
  onChanged,
}: ClassDetailSheetProps) {
  const router = useRouter();
  const [cancelling, setCancelling] = useState(false);
  const [startingAttendance, setStartingAttendance] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const requestRef = useRef(0);

  // Sheet-level action errors clear when the target changes.
  useEffect(() => {
    setActionError(null);
  }, [cls?.id]);

  if (!cls) return null;

  async function handleCancel() {
    if (!cls || cancelling) return;
    if (!window.confirm('Cancel this class? The class stays in history.')) return;
    const requestId = ++requestRef.current;
    setCancelling(true);
    setActionError(null);
    try {
      const resp = await apiFetch(`/api/schedule/${encodeURIComponent(cls.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'cancelled' }),
      });
      const body = (await resp.json().catch(() => null)) as
        | { scheduledClass?: ScheduledClassRow; error?: string }
        | null;
      if (requestRef.current !== requestId) return;
      if (!resp.ok || !body?.scheduledClass) {
        throw new Error(body?.error ?? `Could not cancel (HTTP ${resp.status})`);
      }
      toast.success('Class cancelled');
      onChanged(body.scheduledClass);
      onOpenChange(false);
    } catch (err) {
      if (requestRef.current === requestId) {
        setActionError(err instanceof Error ? err.message : 'Could not cancel');
      }
    } finally {
      if (requestRef.current === requestId) setCancelling(false);
    }
  }

  async function handleAttendance() {
    if (!cls || startingAttendance) return;
    const requestId = ++requestRef.current;
    setStartingAttendance(true);
    setActionError(null);
    try {
      const resp = await apiFetch(
        `/api/schedule/${encodeURIComponent(cls.id)}/attendance`,
        { method: 'POST' },
      );
      const body = (await resp.json().catch(() => null)) as
        | { sessionId?: string; alreadyLinked?: boolean; error?: string }
        | null;
      if (requestRef.current !== requestId) return;
      if (!resp.ok || !body?.sessionId) {
        throw new Error(body?.error ?? `Could not start (HTTP ${resp.status})`);
      }
      // Deep-link into the EXISTING attendance register for this
      // batch+date; marking students continues through the normal
      // attendance flow.
      router.push(
        `/attendance?batch=${encodeURIComponent(cls.batch_id)}&date=${encodeURIComponent(cls.class_date)}`,
      );
      onOpenChange(false);
    } catch (err) {
      if (requestRef.current === requestId) {
        setActionError(
          err instanceof Error ? err.message : 'Could not start attendance',
        );
      }
    } finally {
      if (requestRef.current === requestId) setStartingAttendance(false);
    }
  }

  // Attendance is available for any non-cancelled class: a scheduled
  // class starts its register, a completed one resumes/backfills it.
  // The session link itself is idempotent server-side.
  const canTakeAttendance = cls.status !== 'cancelled';
  const attendanceState = attendanceStateForClass(cls);

  async function handleFinalize() {
    if (!cls?.attendance_session_id || finalizing) return;
    const requestId = ++requestRef.current;
    setFinalizing(true);
    setActionError(null);
    try {
      const resp = await apiFetch(
        `/api/attendance/sessions/${encodeURIComponent(cls.attendance_session_id)}/finalize`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fillPendingPresent: false }),
        },
      );
      const body = (await resp.json().catch(() => null)) as
        | { outcome?: string; error?: string }
        | null;
      if (requestRef.current !== requestId) return;
      if (!resp.ok) {
        throw new Error(body?.error ?? `Could not finalise (HTTP ${resp.status})`);
      }
      toast.success('Attendance finalised');
      onOpenChange(false);
      onChanged(cls);
    } catch (err) {
      if (requestRef.current === requestId) {
        setActionError(err instanceof Error ? err.message : 'Could not finalise');
      }
    } finally {
      if (requestRef.current === requestId) setFinalizing(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2 pr-8">
            <span className="truncate">
              {cls.title || cls.subject || cls.batch?.course?.name || 'Class'}
            </span>
            <Badge
              variant="outline"
              className={`shrink-0 ${scheduleStatusBadgeClass(cls.status)}`}
            >
              {scheduleStatusLabel(cls.status)}
            </Badge>
            <Badge
              variant="outline"
              className={`shrink-0 ${attendanceStateBadgeClass(attendanceState)}`}
            >
              {attendanceStateLabel(attendanceState)}
            </Badge>
          </SheetTitle>
        </SheetHeader>

        {/* Fields */}
        <div className="flex flex-1 flex-col gap-3">
          <div className="grid gap-3">
            <Field
              icon={CalendarDays}
              label="Date"
              value={`${dayHeading(cls.class_date)} · ${shortDateLabel(cls.class_date)}`}
            />
            <Field
              icon={Clock}
              label="Time"
              value={`${formatTime(cls.start_time)} – ${formatTime(cls.end_time)}${
                durationLabel(cls.start_time, cls.end_time)
                  ? ` · ${durationLabel(cls.start_time, cls.end_time)}`
                  : ''
              }`}
            />
            <Field
              icon={Layers}
              label="Batch"
              value={
                cls.batch
                  ? `${cls.batch.name}${
                      cls.batch.course?.name ? ` · ${cls.batch.course.name}` : ''
                    }`
                  : null
              }
            />
            <Field icon={UserRound} label="Teacher" value={cls.instructor} />
            <Field
              icon={BookOpen}
              label="Subject / topic"
              value={[cls.subject, cls.topic].filter(Boolean).join(' · ') || null}
            />
            <Field icon={MapPin} label="Room / location" value={cls.location} />
            <Field icon={NotebookText} label="Notes" value={cls.notes} />
          </div>

          {actionError ? (
            <p className="flex items-start gap-1.5 rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-600 dark:text-red-400">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
              {actionError}
            </p>
          ) : null}

          {canEdit ? (
            <div className="mt-auto flex flex-col gap-2">
              <Button
                type="button"
                onClick={() => void handleAttendance()}
                disabled={!canTakeAttendance || startingAttendance}
              >
                {startingAttendance ? (
                  <Loader2 className="mr-1.5 size-4 animate-spin" />
                ) : (
                  <ClipboardCheck className="mr-1.5 size-4" />
                )}
                {cls.attendance_session_id ? 'Open attendance' : 'Mark Attendance'}
              </Button>
              {cls.attendance_session_id &&
              cls.attendance_session?.status !== 'finalized' ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleFinalize()}
                  disabled={finalizing || cancelling || startingAttendance}
                >
                  {finalizing ? (
                    <Loader2 className="mr-1.5 size-4 animate-spin" />
                  ) : (
                    <ClipboardCheck className="mr-1.5 size-4" />
                  )}
                  Finalise attendance
                </Button>
              ) : null}
              {cls.status === 'cancelled' ? (
                <p className="text-center text-xs text-muted-foreground">
                  Cancelled classes cannot take attendance.
                </p>
              ) : null}
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onEdit(cls)}
                  disabled={cancelling || startingAttendance}
                >
                  <Pencil className="mr-1.5 size-4" />
                  Edit
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleCancel()}
                  disabled={
                    cancelling || startingAttendance || cls.status === 'cancelled'
                  }
                >
                  {cancelling ? (
                    <Loader2 className="mr-1.5 size-4 animate-spin" />
                  ) : (
                    <X className="mr-1.5 size-4" />
                  )}
                  Cancel class
                </Button>
              </div>
            </div>
          ) : (
            <p className="mt-auto rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              Your role is read-only — actions are hidden.
            </p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
