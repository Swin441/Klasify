'use client';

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
  CalendarDays,
  ClipboardCheck,
  Clock,
  Loader2,
  NotebookText,
  Pencil,
  RotateCcw,
  TriangleAlert,
  UserRound,
  X,
} from 'lucide-react';
import type { ScheduledClassRow } from '@/lib/schedule/types';
import {
  durationLabel,
  formatTime,
  scheduleStatusBadgeClass,
  scheduleStatusLabel,
  shortDateLabel,
} from '@/lib/schedule/ui';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';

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
      const resp = await fetch(`/api/schedule/${encodeURIComponent(cls.id)}`, {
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
      const resp = await fetch(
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

  const canTakeAttendance =
    cls.status !== 'cancelled' &&
    !(cls.status === 'completed' && !cls.attendance_session_id);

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
          </SheetTitle>
        </SheetHeader>

        {/* DETAIL_BODY_MARKER */}
      </SheetContent>
    </Sheet>
  );
}
