// ============================================================
// Class schedule service - Phase 14 server-side operations on top of
// the migration 048 schema (scheduled_classes).
//
// The generic operational hierarchy is Course -> Batch -> Class. No
// exam is required to schedule a class: schedules attach directly to
// batches, and the optional metadata is free-form text.
//
// Mirrors the architecture of src/lib/exams/service.ts:
//   - every operation takes an accountId derived from the
//     authenticated server context (never client-supplied),
//   - referenced batches are verified to belong to the account before
//     any write; foreign/unknown resources never leak existence,
//   - every query is scoped by account_id,
//   - recurring generation is bounded by a hard cap and is
//     all-or-nothing (no partial creation when the cap is exceeded),
//   - typed error classes map cleanly onto HTTP statuses.
//
// ATTENDANCE INTEGRATION
// ----------------------
// A scheduled class optionally links to an existing attendance
// session (migration 043). startAttendanceForClass finds-or-creates
// the session for the class's batch+date and links it idempotently,
// so duplicate linkage is impossible. The existing attendance roster
// + save APIs are reused unchanged for actually marking students.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { findSession } from '../attendance/service'
import {
  countRecurringOccurrences,
  validateBatchId,
  validateCancellable,
  validateRecurringCap,
  validateRecurringInput,
  validateScheduleClassInput,
  validateStatusTransition,
  type RecurringScheduleInput,
  type ScheduleClassInput,
  type ScheduleStatus,
  type Weekday,
} from './validation'
import type { ScheduledClassRow } from './types'

// ------------------------------------------------------------
// Errors - same convention as exams/attendance services.
// ------------------------------------------------------------

export class ScheduleValidationError extends Error {
  readonly status = 400 as const
  constructor(message: string) {
    super(message)
    this.name = 'ScheduleValidationError'
  }
}

export class ScheduleNotFoundError extends Error {
  readonly status = 404 as const
  constructor(message = 'Scheduled class not found') {
    super(message)
    this.name = 'ScheduleNotFoundError'
  }
}

function throwDbError(what: string): never {
  throw new Error(`Failed to ${what}`)
}

/** Re-export input types so API routes import them from the service. */
export type { ScheduleClassInput, RecurringScheduleInput, Weekday, ScheduleStatus }

// ------------------------------------------------------------
// Shared helpers
// ------------------------------------------------------------

/** Verify a batch belongs to the account; throws on foreign/unknown. */
async function ensureBatchInAccount(
  db: SupabaseClient,
  accountId: string,
  batchId: string,
): Promise<void> {
  const { data, error } = await db
    .from('batches')
    .select('id')
    .eq('account_id', accountId)
    .eq('id', batchId)
    .maybeSingle()
  if (error) throwDbError('validate batch')
  if (!data) {
    throw new ScheduleValidationError('batch is not in this account')
  }
}

/** Normalise optional text to null-safe trimmed values. */
function textOrNull(value: unknown): string | null {
  if (value == null) return null
  const trimmed = String(value).trim()
  return trimmed.length > 0 ? trimmed : null
}

const CLASS_SELECT =
  '*, batch:batches(*, course:courses(*)), attendance_session:attendance_sessions(status, finalized_at)'

/** Map a raw row (embed result) to the wire contract. */
function toRow(row: Record<string, unknown>): ScheduledClassRow {
  return row as unknown as ScheduledClassRow
}

// ------------------------------------------------------------
// Create - single class
// ------------------------------------------------------------

export async function createScheduledClass(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  input: ScheduleClassInput,
): Promise<ScheduledClassRow> {
  const validationError = validateScheduleClassInput(input)
  if (validationError) throw new ScheduleValidationError(validationError)

  const batchId = String(input.batch_id)
  await ensureBatchInAccount(db, accountId, batchId)

  const { data, error } = await db
    .from('scheduled_classes')
    .insert({
      account_id: accountId,
      batch_id: batchId,
      class_date: String(input.class_date),
      start_time: String(input.start_time).trim(),
      end_time: String(input.end_time).trim(),
      title: textOrNull(input.title),
      subject: textOrNull(input.subject),
      topic: textOrNull(input.topic),
      instructor: textOrNull(input.instructor),
      location: textOrNull(input.location),
      notes: textOrNull(input.notes),
      status: input.status == null ? 'scheduled' : (input.status as ScheduleStatus),
      created_by: userId,
    })
    .select(CLASS_SELECT)
    .single()
  if (error) throwDbError('create scheduled class')
  return toRow(data)
}

// ------------------------------------------------------------
// Create - recurring weekly schedule
// ------------------------------------------------------------

/**
 * Build the ordered list of occurrence dates for a recurring schedule,
 * derived from the validated start/end range and selected weekdays.
 */
export function buildOccurrenceDates(
  startDate: string,
  endDate: string,
  weekdays: readonly Weekday[],
): string[] {
  const wanted = new Set<number>()
  for (const day of weekdays) {
    const jsDay =
      day === 'sunday' ? 0
      : day === 'monday' ? 1
      : day === 'tuesday' ? 2
      : day === 'wednesday' ? 3
      : day === 'thursday' ? 4
      : day === 'friday' ? 5
      : 6
    wanted.add(jsDay)
  }
  const dates: string[] = []
  const cursor = new Date(`${startDate}T00:00:00.000Z`)
  const end = new Date(`${endDate}T00:00:00.000Z`)
  while (cursor <= end) {
    if (wanted.has(cursor.getUTCDay())) {
      dates.push(cursor.toISOString().slice(0, 10))
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return dates
}

export async function createRecurringSchedule(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  input: RecurringScheduleInput,
): Promise<{ created: number }> {
  const validationError = validateRecurringInput(input)
  if (validationError) throw new ScheduleValidationError(validationError)

  const batchId = String(input.batch_id)
  const startDate = String(input.start_date)
  const endDate = String(input.end_date)
  const weekdays = input.weekdays as Weekday[]

  await ensureBatchInAccount(db, accountId, batchId)

  // Authoritative count + cap enforcement BEFORE any write, so a
  // failed recurring request never partially creates records.
  const count = countRecurringOccurrences(startDate, endDate, weekdays)
  const capError = validateRecurringCap(count)
  if (capError) throw new ScheduleValidationError(capError)

  const dates = buildOccurrenceDates(startDate, endDate, weekdays)
  const startTime = String(input.start_time).trim()
  const endTime = String(input.end_time).trim()

  // Duplicate-skip: the unique constraint on (account_id, batch_id,
  // class_date, start_time) (migration 048) would turn a re-submitted
  // or overlapping recurring range into an opaque 500. Fetch the
  // occurrences that already exist and create only the missing ones,
  // so re-running a schedule is safe and the count is honest.
  const { data: existing, error: existingErr } = await db
    .from('scheduled_classes')
    .select('class_date')
    .eq('account_id', accountId)
    .eq('batch_id', batchId)
    .eq('start_time', startTime)
    .in('class_date', dates)
  if (existingErr) throwDbError('check existing scheduled classes')
  const existingDates = new Set(
    ((existing ?? []) as Array<{ class_date: string }>).map(
      (row) => row.class_date,
    ),
  )

  const payload = dates
    .filter((class_date) => !existingDates.has(class_date))
    .map((class_date) => ({
      account_id: accountId,
      batch_id: batchId,
      class_date,
      start_time: startTime,
      end_time: endTime,
      title: textOrNull(input.title),
      subject: textOrNull(input.subject),
      topic: textOrNull(input.topic),
      instructor: textOrNull(input.instructor),
      location: textOrNull(input.location),
      notes: null,
      status: 'scheduled' as const,
      created_by: userId,
    }))

  // Every occurrence already exists - nothing to write.
  if (payload.length === 0) return { created: 0 }

  const { error } = await db.from('scheduled_classes').insert(payload)
  if (error) throwDbError('create recurring schedule')
  return { created: payload.length }
}

// ------------------------------------------------------------
// Read / query
// ------------------------------------------------------------

export interface ScheduleFilters {
  date?: string
  from?: string
  to?: string
  batchId?: string
  status?: ScheduleStatus
}

/** List scheduled classes scoped to the account, oldest-first. */
export async function listSchedule(
  db: SupabaseClient,
  accountId: string,
  filters: ScheduleFilters = {},
): Promise<ScheduledClassRow[]> {
  let query = db
    .from('scheduled_classes')
    .select(CLASS_SELECT)
    .eq('account_id', accountId)

  if (filters.date) query = query.eq('class_date', filters.date)
  if (filters.from) query = query.gte('class_date', filters.from)
  if (filters.to) query = query.lte('class_date', filters.to)
  if (filters.batchId) query = query.eq('batch_id', filters.batchId)
  if (filters.status) query = query.eq('status', filters.status)

  const { data, error } = await query
    .order('class_date', { ascending: true })
    .order('start_time', { ascending: true })
  if (error) throwDbError('list scheduled classes')
  return (data ?? []).map((row: Record<string, unknown>) => toRow(row))
}

/** Today's classes in chronological (start-time) order. */
export async function getTodaySchedule(
  db: SupabaseClient,
  accountId: string,
  date: string,
): Promise<ScheduledClassRow[]> {
  return listSchedule(db, accountId, { date })
}

/** A single scheduled class; foreign/unknown → 404. */
export async function getScheduledClass(
  db: SupabaseClient,
  accountId: string,
  id: string,
): Promise<ScheduledClassRow> {
  const { data, error } = await db
    .from('scheduled_classes')
    .select(CLASS_SELECT)
    .eq('account_id', accountId)
    .eq('id', id)
    .maybeSingle()
  if (error) throwDbError('load scheduled class')
  if (!data) throw new ScheduleNotFoundError()
  return toRow(data)
}

// ------------------------------------------------------------
// Update / cancel
// ------------------------------------------------------------

export interface ScheduleClassPatch {
  batch_id?: unknown
  class_date?: unknown
  start_time?: unknown
  end_time?: unknown
  title?: unknown
  subject?: unknown
  topic?: unknown
  instructor?: unknown
  location?: unknown
  notes?: unknown
  status?: unknown
}

export async function updateScheduledClass(
  db: SupabaseClient,
  accountId: string,
  id: string,
  patch: ScheduleClassPatch,
): Promise<ScheduledClassRow> {
  const current = await getScheduledClass(db, accountId, id)

  // Optional batch move: the edit sheet sends batch_id on every save.
  // Validate + verify ownership before any write; foreign/unknown
  // batches are rejected with the same validation error surface.
  let batchId = current.batch_id
  if (patch.batch_id !== undefined) {
    const batchErr = validateBatchId(patch.batch_id)
    if (batchErr) throw new ScheduleValidationError(batchErr)
    batchId = String(patch.batch_id)
    if (batchId !== current.batch_id) {
      await ensureBatchInAccount(db, accountId, batchId)
    }
  }

  // Status lifecycle is enforced before any write.
  if (patch.status !== undefined) {
    const transitionErr = validateStatusTransition(current.status, patch.status)
    if (transitionErr) throw new ScheduleValidationError(transitionErr)
  }

  const startTime =
    patch.start_time !== undefined ? String(patch.start_time) : current.start_time
  const endTime =
    patch.end_time !== undefined ? String(patch.end_time) : current.end_time
  if (
    patch.start_time !== undefined ||
    patch.end_time !== undefined ||
    patch.class_date !== undefined ||
    patch.batch_id !== undefined
  ) {
    const merged = validateScheduleClassInput({
      batch_id: batchId,
      class_date: patch.class_date ?? current.class_date,
      start_time: startTime,
      end_time: endTime,
      title: patch.title === undefined ? current.title : patch.title,
      subject: patch.subject === undefined ? current.subject : patch.subject,
      topic: patch.topic === undefined ? current.topic : patch.topic,
      instructor:
        patch.instructor === undefined ? current.instructor : patch.instructor,
      notes: patch.notes === undefined ? current.notes : patch.notes,
    })
    if (merged) throw new ScheduleValidationError(merged)
  }

  const { data, error } = await db
    .from('scheduled_classes')
    .update({
      ...(patch.batch_id !== undefined && batchId !== current.batch_id
        ? { batch_id: batchId }
        : {}),
      ...(patch.class_date !== undefined
        ? { class_date: String(patch.class_date) }
        : {}),
      ...(patch.start_time !== undefined
        ? { start_time: String(patch.start_time).trim() }
        : {}),
      ...(patch.end_time !== undefined
        ? { end_time: String(patch.end_time).trim() }
        : {}),
      ...(patch.title !== undefined ? { title: textOrNull(patch.title) } : {}),
      ...(patch.subject !== undefined
        ? { subject: textOrNull(patch.subject) }
        : {}),
      ...(patch.topic !== undefined ? { topic: textOrNull(patch.topic) } : {}),
      ...(patch.instructor !== undefined
        ? { instructor: textOrNull(patch.instructor) }
        : {}),
      ...(patch.location !== undefined
        ? { location: textOrNull(patch.location) }
        : {}),
      ...(patch.notes !== undefined ? { notes: textOrNull(patch.notes) } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
    })
    .eq('account_id', accountId)
    .eq('id', id)
    .select(CLASS_SELECT)
    .single()
  if (error) throwDbError('update scheduled class')
  return toRow(data)
}

/**
 * Cancel a scheduled class via a status transition. Historical context
 * is preserved - the row is never deleted.
 */
export async function cancelScheduledClass(
  db: SupabaseClient,
  accountId: string,
  id: string,
): Promise<ScheduledClassRow> {
  const current = await getScheduledClass(db, accountId, id)
  const cancelErr = validateCancellable(current.status)
  if (cancelErr) throw new ScheduleValidationError(cancelErr)

  const { data, error } = await db
    .from('scheduled_classes')
    .update({ status: 'cancelled' })
    .eq('account_id', accountId)
    .eq('id', id)
    .select(CLASS_SELECT)
    .single()
  if (error) throwDbError('cancel scheduled class')
  return toRow(data)
}

// ------------------------------------------------------------
// Attendance integration
// ------------------------------------------------------------

export interface StartAttendanceResult {
  sessionId: string
  /** True when the class was already linked to this session (idempotent). */
  alreadyLinked: boolean
  batchId: string
  classDate: string
}

/**
 * Start (or resume) attendance for a scheduled class by linking it to
 * the existing attendance_sessions row for its batch+date.
 *
 * Idempotent: if the class is already linked, the existing link is
 * returned untouched - duplicate linkage is impossible. The attendance
 * session itself is created only if one does not already exist,
 * keeping the existing manual attendance flow intact. Marking
 * individual students continues to happen through the existing
 * roster/save attendance APIs (this never touches records).
 */
export async function startAttendanceForClass(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  classId: string,
): Promise<StartAttendanceResult> {
  const cls = await getScheduledClass(db, accountId, classId)

  if (cls.status === 'cancelled') {
    throw new ScheduleValidationError('cannot take attendance for a cancelled class')
  }

  // Idempotent: already linked -> return existing session untouched.
  if (cls.attendance_session_id) {
    return {
      sessionId: cls.attendance_session_id,
      alreadyLinked: true,
      batchId: cls.batch_id,
      classDate: cls.class_date,
    }
  }

  // Find-or-create the attendance session for the batch+date. Missing
  // session creation mirrors attendance/service.ts saveAttendance.
  let session: { id: string } | null = await findSession(db, accountId, cls.batch_id, cls.class_date)
  if (!session) {
    const { data: sessData, error: sessErr } = await db
      .from('attendance_sessions')
      .insert({
        account_id: accountId,
        batch_id: cls.batch_id,
        attendance_date: cls.class_date,
        created_by: userId,
      })
      .select('id')
      .single()
    if (sessErr) throwDbError('start attendance for scheduled class')
    session = sessData
  }

  // Link the class to the session.
  const { error: linkErr } = await db
    .from('scheduled_classes')
    .update({ attendance_session_id: session.id })
    .eq('account_id', accountId)
    .eq('id', classId)
  if (linkErr) throwDbError('link scheduled class to attendance')

  return {
    sessionId: session.id as string,
    alreadyLinked: false,
    batchId: cls.batch_id,
    classDate: cls.class_date,
  }
}
