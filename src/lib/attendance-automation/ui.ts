// ============================================================
// Attendance automation UI helpers - pure, unit-testable, no I/O.
//
// Derived attendance STATES for a scheduled class card / detail
// sheet. The states are computed from data the schedule API already
// returns (class status, linked session status) plus the class's own
// date/time and the current clock:
//
//   cancelled          - the class itself is cancelled (never automates)
//   not_started        - no attendance session linked yet
//   awaiting_responses - session active, response window still open
//   needs_review       - session active, window closed: pending
//                        students (no record row) need staff attention
//   finalized          - session finalised (authoritative)
//
// "Pending" is never a stored status - it is the absence of a record
// row, so a non-responder can never be silently marked absent.
// ============================================================

import type { ScheduledClassRow } from '@/lib/schedule/types'
import {
  classEndDate,
  responseWindowCloseDate,
} from './constants'

export type AttendanceState =
  | 'cancelled'
  | 'not_started'
  | 'awaiting_responses'
  | 'needs_review'
  | 'finalized'

/**
 * Derive the attendance state for a scheduled class at a given moment.
 * `now` defaults to the current time and can be injected for tests.
 */
export function attendanceStateForClass(
  cls: Pick<
    ScheduledClassRow,
    'status' | 'class_date' | 'end_time' | 'attendance_session'
  >,
  now: Date = new Date(),
): AttendanceState {
  if (cls.status === 'cancelled') return 'cancelled'

  const session = cls.attendance_session
  if (!session) return 'not_started'
  if (session.status === 'finalized') return 'finalized'

  // Any active session's window closes at end + delay + window.
  const anchor = classEndDate(cls.class_date, cls.end_time)
  if (Number.isNaN(anchor.getTime())) return 'awaiting_responses'
  const close = responseWindowCloseDate(cls.class_date, cls.end_time)
  if (now.getTime() >= close.getTime()) return 'needs_review'
  return 'awaiting_responses'
}

/** Human label for a derived attendance state. */
export function attendanceStateLabel(state: AttendanceState): string {
  switch (state) {
    case 'cancelled':
      return 'Cancelled'
    case 'not_started':
      return 'Not started'
    case 'awaiting_responses':
      return 'Awaiting responses'
    case 'needs_review':
      return 'Needs review'
    case 'finalized':
      return 'Finalized'
  }
}

/** Badge styling per derived attendance state. */
export function attendanceStateBadgeClass(state: AttendanceState): string {
  switch (state) {
    case 'cancelled':
      return 'border-red-500/40 bg-red-500/15 text-red-600 dark:text-red-400'
    case 'not_started':
      return 'border-border bg-muted text-muted-foreground'
    case 'awaiting_responses':
      return 'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-400'
    case 'needs_review':
      return 'border-sky-500/40 bg-sky-500/15 text-sky-600 dark:text-sky-400'
    case 'finalized':
      return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
  }
}