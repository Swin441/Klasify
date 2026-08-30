// ============================================================
// Class schedule UI helpers - pure, unit-testable, no I/O.
//
// Client-side display helpers for the Phase 14 schedule operations UI
// (src/app/(dashboard)/schedule + src/components/schedule). Same
// convention as src/lib/exams/ui.ts: functions are total, never throw
// on bad input, and only shape data the schedule API already scoped to
// the authenticated account.
// ============================================================

import {
  SCHEDULE_STATUSES,
  WEEKDAY_LABELS,
  type ScheduleStatus,
  type Weekday,
} from './validation'
import type { ScheduledClassRow } from './types'

/** Human label for a schedule status; unknown values fall back safely. */
export function scheduleStatusLabel(status: unknown): string {
  if (status === 'completed') return 'Completed'
  if (status === 'cancelled') return 'Cancelled'
  return 'Scheduled'
}

/** Badge styling per schedule status; unknown values get neutral style. */
export function scheduleStatusBadgeClass(status: unknown): string {
  if (status === 'completed') {
    return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
  }
  if (status === 'cancelled') {
    return 'border-red-500/40 bg-red-500/15 text-red-600 dark:text-red-400'
  }
  if (status === 'scheduled') {
    return 'border-sky-500/40 bg-sky-500/15 text-sky-600 dark:text-sky-400'
  }
  return 'border-border bg-muted text-muted-foreground'
}

/** Human label ("Monday") for a lowercase weekday id. */
export function weekdayLabel(weekday: Weekday): string {
  return WEEKDAY_LABELS[weekday] ?? weekday
}

/** Short uppercase label used for weekday chips ("MON"). */
export function weekdayShortLabel(weekday: Weekday): string {
  const full = weekdayLabel(weekday)
  return full.slice(0, 3).toUpperCase()
}

/**
 * Chronological ordering of classes by date then start time. Input is
 * never mutated. The schedule API already returns classes in this
 * order, but the UI re-sorts after local edits (e.g. after a cancel).
 */
export function sortClassesByDateTime(
  rows: readonly ScheduledClassRow[],
): ScheduledClassRow[] {
  return [...rows].sort((a, b) => {
    if (a.class_date !== b.class_date) {
      return a.class_date < b.class_date ? -1 : 1
    }
    if (a.start_time !== b.start_time) {
      return a.start_time < b.start_time ? -1 : 1
    }
    return a.id.localeCompare(b.id)
  })
}

/** Uppercase day name of a YYYY-MM-DD date ("MONDAY"). */
export function dayHeading(classDate: string): string {
  const [y, m, d] = classDate.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  if (Number.isNaN(date.getTime())) return ''
  return date
    .toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })
    .toUpperCase()
}

/** Short date label for a YYYY-MM-DD string ("12 Sep"). */
export function shortDateLabel(classDate: string): string {
  const [y, m, d] = classDate.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  if (Number.isNaN(date.getTime())) return classDate
  const month = date.toLocaleDateString('en-US', {
    month: 'short',
    timeZone: 'UTC',
  })
  return `${d} ${month}`
}

/** Human-friendly 12h time from an HH:MM string ("5:00 PM"). */
export function formatTime(time: string): string {
  const match = /^(\d{2}):(\d{2})$/.exec(time)
  if (!match) return time
  const hours = Number(match[1])
  const minutes = Number(match[2])
  const period = hours >= 12 ? 'PM' : 'AM'
  const displayHour = hours % 12 === 0 ? 12 : hours % 12
  const minutePart = minutes === 0 ? '' : `:${String(minutes).padStart(2, '0')}`
  return `${displayHour}${minutePart} ${period}`
}

/** Duration in minutes between the class start and end times. */
export function classDurationMinutes(startTime: string, endTime: string): number {
  const parse = (t: string): number | null => {
    const match = /^(\d{2}):(\d{2})$/.exec(t)
    if (!match) return null
    return Number(match[1]) * 60 + Number(match[2])
  }
  const s = parse(startTime)
  const e = parse(endTime)
  if (s == null || e == null || e <= s) return 0
  return e - s
}

/** Human duration label ("60 min", "1 hr 30 min"). */
export function durationLabel(startTime: string, endTime: string): string {
  const minutes = classDurationMinutes(startTime, endTime)
  if (minutes <= 0) return ''
  const hours = Math.floor(minutes / 60)
  const rem = minutes % 60
  if (hours === 0) return `${minutes} min`
  if (rem === 0) return `${hours} hr`
  return `${hours} hr ${rem} min`
}

/**
 * Group classes chronologically by day. Returns an array of
 * [classDate, classes] pairs in date order (classes within a day are
 * sorted by start time).
 */
export function groupByDay(
  rows: readonly ScheduledClassRow[],
): Array<{ classDate: string; items: ScheduledClassRow[] }> {
  const sorted = sortClassesByDateTime(rows)
  const map = new Map<string, ScheduledClassRow[]>()
  for (const row of sorted) {
    const list = map.get(row.class_date) ?? []
    list.push(row)
    map.set(row.class_date, list)
  }
  return Array.from(map, ([classDate, items]) => ({ classDate, items }))
}

/**
 * True iff a class is "upcoming" given the local date and current time
 * (in HH:MM). A class is upcoming when it is scheduled, on or after
 * today, and its start time has not yet passed. Used by the Today view
 * to separate current/upcoming from completed.
 */
export function isUpcoming(
  row: Pick<ScheduledClassRow, 'status' | 'class_date' | 'start_time'>,
  today: string,
  nowTime: string,
): boolean {
  if (row.status !== 'scheduled') return false
  if (row.class_date > today) return true
  if (row.class_date < today) return false
  return row.start_time > nowTime
}

/**
 * Pick the next upcoming class from a list (used for the Student 360
 * "upcoming classes" context). Returns null when none applies.
 */
export function nextUpcoming(
  rows: readonly ScheduledClassRow[],
  today: string,
  nowTime: string,
): ScheduledClassRow | null {
  for (const row of sortClassesByDateTime(rows)) {
    if (isUpcoming(row, today, nowTime)) return row
  }
  return null
}

/** All status values, exposed as a read-only list for UI iteration. */
export const SCHEDULE_STATUS_LIST: readonly ScheduleStatus[] = SCHEDULE_STATUSES
