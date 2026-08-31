// ============================================================
// Class schedule types - Phase 14.
//
// The wire contract between the schedule service and the UI
// (GET/POST /api/schedule, etc.). Rows returned by the service are
// account-scoped (the account is derived server-side) and embed the
// batch + course context so the UI never fans out per batch.
//
// Mirrors the response-shape convention in src/lib/exams/service.ts.
// ============================================================

import type { ScheduleStatus } from './validation'

/** The batch (and its course) embedded on every returned class row. */
export interface ScheduleBatchContext {
  id: string
  name: string
  course_id: string
  course?: { id: string; name: string } | { name: string } | null
}

/** One scheduled class row as returned by the schedule service. */
export interface ScheduledClassRow {
  id: string
  account_id: string
  batch_id: string
  class_date: string
  start_time: string
  end_time: string
  title: string | null
  subject: string | null
  topic: string | null
  instructor: string | null
  /** Optional room/location label (migration 049). */
  location: string | null
  notes: string | null
  status: ScheduleStatus
  attendance_session_id: string | null
  /** Linked attendance session state (Phase 15), when one exists. */
  attendance_session?: { status: string; finalized_at: string | null } | null
  created_at: string
  updated_at: string
  /** Embedded batch context (with course name when resolvable). */
  batch?: ScheduleBatchContext | null
}

// Request-payload types are defined alongside their validators; re-exported
// here so UI code has a single types module to import from.
export type {
  ScheduleClassInput,
  RecurringScheduleInput,
  Weekday,
} from './validation'
