// ============================================================
// Class schedule validation - pure, unit-testable, no I/O.
//
// Validates the Phase 14 schedule domain on top of the schema
// created by migration 048_schedule.sql (scheduled_classes).
//
// The generic hierarchy is Course -> Batch -> Class. Nothing here
// depends on an exam - scheduling attaches directly to a batch and
// the optional metadata (title/subject/topic/instructor/notes) is
// free-form text with no exam coupling.
//
// Every validator returns `null` when valid, or a human-readable
// error string - same convention as src/lib/exams/validation.ts.
// UUID checks reuse src/lib/deals/validation.
// ============================================================

import { isValidUuid } from '../deals/validation'

// ------------------------------------------------------------
// Limits - mirror migration 048 CHECK constraints.
// ------------------------------------------------------------

export const SCHEDULE_TEXT_MAX = 200
export const NOTES_MAX = 2000

/** Status values stored on scheduled_classes.status (migration 048). */
export const SCHEDULE_STATUSES = ['scheduled', 'completed', 'cancelled'] as const
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number]

/** Weekday identifiers accepted for a recurring weekly schedule. */
export const WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const
export type Weekday = (typeof WEEKDAYS)[number]

/** ISO weekday number (JS Date.getUTCDay(): 0 = Sunday). */
export const WEEKDAY_TO_JS_DAY: Record<Weekday, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
}

/** Human labels for UI + recurring summary. */
export const WEEKDAY_LABELS: Record<Weekday, string> = {
  monday: 'Monday',
  tuesday: 'Tuesday',
  wednesday: 'Wednesday',
  thursday: 'Thursday',
  friday: 'Friday',
  saturday: 'Saturday',
  sunday: 'Sunday',
}

/**
 * Hard cap on how many scheduled class rows a single recurring
 * schedule may generate. 366 covers the widest reasonable range at
 * daily frequency while preventing accidental massive record creation.
 */
export const RECURRING_MAX_CLASSES = 366

// ------------------------------------------------------------
// Field helpers
// ------------------------------------------------------------

/** Generic bounded optional text helper (mirrors coaching validators). */
export function validateScheduleText(
  value: unknown,
  field: string,
  max: number,
): string | null {
  if (value == null || value === '') return null // optional
  if (typeof value !== 'string') return `${field} must be text`
  if (value.trim().length > max) {
    return `${field} must be ${max} characters or fewer`
  }
  return null
}

/** Required UUID batch reference. */
export function validateBatchId(value: unknown): string | null {
  if (!isValidUuid(value)) return 'batch is required'
  return null
}

/** Strict ISO YYYY-MM-DD class date. */
export function validateClassDate(value: unknown): string | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) {
    return 'class date is required'
  }
  if (typeof value !== 'string') return 'class date must be a string'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return 'class date must be YYYY-MM-DD'
  }
  const [y, m, d] = value.split('-').map(Number)
  const utcDate = new Date(Date.UTC(y, m - 1, d))
  if (
    utcDate.getUTCFullYear() !== y ||
    utcDate.getUTCMonth() + 1 !== m ||
    utcDate.getUTCDate() !== d
  ) {
    return 'class date must be a valid date'
  }
  return null
}

/**
 * Validate an HH:MM (24h) time string.
 */
export function validateTime(value: unknown, field: string): string | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) {
    return `${field} is required`
  }
  if (typeof value !== 'string') return `${field} must be a string`
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim())
  if (!match) return `${field} must be HH:MM`
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return `${field} must be a valid time`
  return null
}

/**
 * Validate that end time is strictly after start time.
 * Assumes both already passed validateTime.
 */
export function validateTimeRange(start: unknown, end: unknown): string | null {
  const s = typeof start === 'string' ? start.trim() : ''
  const e = typeof end === 'string' ? end.trim() : ''
  if (!s || !e) return 'start and end time are required'
  if (e <= s) return 'end time must be after the start time'
  return null
}

export function validateScheduleStatus(value: unknown): string | null {
  if (value == null) return 'status is required'
  if (!SCHEDULE_STATUSES.includes(value as ScheduleStatus)) {
    return 'status must be scheduled, completed, or cancelled'
  }
  return null
}

// ------------------------------------------------------------
// Status lifecycle
// ------------------------------------------------------------

/**
 * Allowed transitions between statuses. Cancellation never destroys
 * a record - it is always a status change. A class can be reopened
 * from completed/cancelled back to scheduled for corrections.
 */
export const ALLOWED_TRANSITIONS: Record<ScheduleStatus, readonly ScheduleStatus[]> = {
  scheduled: ['completed', 'cancelled'],
  completed: ['scheduled', 'cancelled'],
  cancelled: ['scheduled'],
}

/** True iff `next` is a valid move from `current` (equal allowed = no-op). */
export function isAllowedTransition(
  current: ScheduleStatus,
  next: ScheduleStatus,
): boolean {
  if (current === next) return true
  return ALLOWED_TRANSITIONS[current].includes(next)
}

/**
 * Validate a status change. Returns `null` when `next` equals `current`
 * (the common case for an update that does not touch status) or is a
 * valid lifecycle move.
 */
export function validateStatusTransition(
  current: unknown,
  next: unknown,
): string | null {
  const currentErr = validateScheduleStatus(current)
  if (currentErr) return currentErr
  const nextErr = validateScheduleStatus(next)
  if (nextErr) return nextErr
  if (!isAllowedTransition(current as ScheduleStatus, next as ScheduleStatus)) {
    return `cannot change status from ${String(current)} to ${String(next)}`
  }
  return null
}

/**
 * Validate that a class may be cancelled. Cancels must only be applied
 * to a class that is not already cancelled.
 */
export function validateCancellable(current: unknown): string | null {
  const currentErr = validateScheduleStatus(current)
  if (currentErr) return currentErr
  if (current === 'cancelled') return 'this class is already cancelled'
  return null
}

// ------------------------------------------------------------
// Single-class input
// ------------------------------------------------------------

/** Payload accepted by POST /api/schedule (single class). */
export interface ScheduleClassInput {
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

/** Composite validation - returns the first error, or null. */
export function validateScheduleClassInput(input: unknown): string | null {
  if (input == null || typeof input !== 'object') return 'input is missing'
  const i = input as ScheduleClassInput

  const batchErr = validateBatchId(i.batch_id)
  if (batchErr) return batchErr

  const dateErr = validateClassDate(i.class_date)
  if (dateErr) return dateErr

  const startErr = validateTime(i.start_time, 'start time')
  if (startErr) return startErr
  const endErr = validateTime(i.end_time, 'end time')
  if (endErr) return endErr
  const rangeErr = validateTimeRange(i.start_time, i.end_time)
  if (rangeErr) return rangeErr

  const titleErr = validateScheduleText(i.title, 'title', SCHEDULE_TEXT_MAX)
  if (titleErr) return titleErr
  const subjectErr = validateScheduleText(i.subject, 'subject', SCHEDULE_TEXT_MAX)
  if (subjectErr) return subjectErr
  const topicErr = validateScheduleText(i.topic, 'topic', SCHEDULE_TEXT_MAX)
  if (topicErr) return topicErr
  const instructorErr = validateScheduleText(
    i.instructor,
    'instructor',
    SCHEDULE_TEXT_MAX,
  )
  if (instructorErr) return instructorErr
  const locationErr = validateScheduleText(i.location, 'location', SCHEDULE_TEXT_MAX)
  if (locationErr) return locationErr
  const notesErr = validateScheduleText(i.notes, 'notes', NOTES_MAX)
  if (notesErr) return notesErr

  if (i.status !== undefined) {
    const statusErr = validateScheduleStatus(i.status)
    if (statusErr) return statusErr
  }

  return null
}

// ------------------------------------------------------------
// Recurring weekly schedule
// ------------------------------------------------------------

/** Payload accepted by POST /api/schedule/recurring. */
export interface RecurringScheduleInput {
  batch_id?: unknown
  start_date?: unknown
  end_date?: unknown
  weekdays?: unknown
  start_time?: unknown
  end_time?: unknown
  title?: unknown
  subject?: unknown
  topic?: unknown
  instructor?: unknown
  location?: unknown
}

export function validateWeekday(value: unknown): string | null {
  if (typeof value !== 'string' || !WEEKDAYS.includes(value as Weekday)) {
    return 'weekday must be one of: monday..sunday'
  }
  return null
}

/**
 * Count how many dates in the inclusive [startDate, endDate] range
 * fall on one of `weekdays`. Pure - used both to enforce the cap in
 * the service and to build the human-readable summary in the UI.
 */
export function countRecurringOccurrences(
  startDate: string,
  endDate: string,
  weekdays: readonly Weekday[],
): number {
  if (weekdays.length === 0) return 0
  const start = new Date(`${startDate}T00:00:00.000Z`)
  const end = new Date(`${endDate}T00:00:00.000Z`)
  if (
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime()) ||
    end < start
  ) {
    return 0
  }
  const wanted = new Set(weekdays.map((w) => WEEKDAY_TO_JS_DAY[w]))
  let count = 0
  const cursor = new Date(start)
  while (cursor <= end) {
    if (wanted.has(cursor.getUTCDay())) count += 1
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return count
}

/** Composite recurring validation - returns the first error, or null. */
export function validateRecurringInput(input: unknown): string | null {
  if (input == null || typeof input !== 'object') return 'input is missing'
  const i = input as RecurringScheduleInput

  const batchErr = validateBatchId(i.batch_id)
  if (batchErr) return batchErr

  const startErr = validateClassDate(i.start_date)
  if (startErr) return startErr
  const endErr = validateClassDate(i.end_date)
  if (endErr) return endErr

  if (
    typeof i.start_date === 'string' &&
    typeof i.end_date === 'string' &&
    i.start_date > i.end_date
  ) {
    return 'end date must be on or after the start date'
  }

  if (!Array.isArray(i.weekdays) || i.weekdays.length === 0) {
    return 'select at least one weekday'
  }
  for (const day of i.weekdays) {
    const dayErr = validateWeekday(day)
    if (dayErr) return dayErr
  }

  const startTimeErr = validateTime(i.start_time, 'start time')
  if (startTimeErr) return startTimeErr
  const endTimeErr = validateTime(i.end_time, 'end time')
  if (endTimeErr) return endTimeErr
  const rangeErr = validateTimeRange(i.start_time, i.end_time)
  if (rangeErr) return rangeErr

  const titleErr = validateScheduleText(i.title, 'title', SCHEDULE_TEXT_MAX)
  if (titleErr) return titleErr
  const subjectErr = validateScheduleText(i.subject, 'subject', SCHEDULE_TEXT_MAX)
  if (subjectErr) return subjectErr
  const topicErr = validateScheduleText(i.topic, 'topic', SCHEDULE_TEXT_MAX)
  if (topicErr) return topicErr
  const instructorErr = validateScheduleText(
    i.instructor,
    'instructor',
    SCHEDULE_TEXT_MAX,
  )
  if (instructorErr) return instructorErr
  const locationErr = validateScheduleText(i.location, 'location', SCHEDULE_TEXT_MAX)
  if (locationErr) return locationErr

  return null
}

/** Validate the computed occurrence count against the hard cap. */
export function validateRecurringCap(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) {
    return 'no classes would be created for the selected weekdays and range'
  }
  if (count > RECURRING_MAX_CLASSES) {
    return `this schedule would create ${count} classes, exceeding the limit of ${RECURRING_MAX_CLASSES}. Shorten the date range or reduce the weekdays.`
  }
  return null
}

