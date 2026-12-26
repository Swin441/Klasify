'use client';
import { apiFetch } from "@/lib/api-client";

// ============================================================
// useStartAttendance - Phase 14 shared hook that links a scheduled
// class to its attendance session (idempotent server-side) and then
// deep-links into the EXISTING /attendance register for the class's
// batch+date. Marking individual students keeps flowing through the
// normal attendance roster/save APIs - no second attendance system.
// ============================================================

import { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

interface StartAttendanceArgs {
  classId: string;
  batchId: string;
  classDate: string;
}

export function useStartAttendance() {
  const router = useRouter();
  // The id of the class whose attendance is being started, so callers
  // can show per-row pending state in a list.
  const [startingId, setStartingId] = useState<string | null>(null);

  const start = useCallback(
    async ({ classId, batchId, classDate }: StartAttendanceArgs) => {
      if (startingId) return;
      setStartingId(classId);
      try {
        const resp = await apiFetch(
          `/api/schedule/${encodeURIComponent(classId)}/attendance`,
          { method: 'POST' },
        );
        const body = (await resp.json().catch(() => null)) as
          | { sessionId?: string; error?: string }
          | null;
        if (!resp.ok || !body?.sessionId) {
          throw new Error(
            body?.error ?? `Could not start attendance (HTTP ${resp.status})`,
          );
        }
        router.push(
          `/attendance?batch=${encodeURIComponent(batchId)}&date=${encodeURIComponent(classDate)}`,
        );
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : 'Could not start attendance',
        );
      } finally {
        setStartingId(null);
      }
    },
    [router, startingId],
  );

  return { start, startingId };
}