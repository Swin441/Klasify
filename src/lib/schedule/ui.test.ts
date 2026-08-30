import { describe, expect, test } from 'vitest'
import {
  dayHeading,
  durationLabel,
  formatTime,
  groupByDay,
  isUpcoming,
  nextUpcoming,
  scheduleStatusLabel,
  shortDateLabel,
  sortClassesByDateTime,
} from './ui'
import type { ScheduledClassRow } from './types'

// Minimal factory for ScheduledClassRow — only the fields the pure
// helpers actually touch, so tests stay focused on the helper.
function makeClass(over: Partial<ScheduledClassRow>): ScheduledClassRow {
  return {
    id: over.id ?? 'id',
    class_date: over.class_date ?? '2026-09-10',
    start_time: over.start_time ?? '10:00',
    end_time: over.end_time ?? '11:00',
    status: over.status ?? 'scheduled',
    batch: over.batch,
    title: over.title,
    subject: over.subject,
    topic: over.topic,
  } as unknown as ScheduledClassRow
}

describe('scheduleStatusLabel', () => {
  test('labels each status, unknown falls back to Scheduled', () => {
    expect(scheduleStatusLabel('completed')).toBe('Completed')
    expect(scheduleStatusLabel('cancelled')).toBe('Cancelled')
    expect(scheduleStatusLabel('scheduled')).toBe('Scheduled')
    expect(scheduleStatusLabel('weird')).toBe('Scheduled')
  })
})

describe('sortClassesByDateTime', () => {
  test('sorts by date then start time, input unmutated', () => {
    const rows = [
      makeClass({ id: 'a', class_date: '2026-09-02', start_time: '17:00' }),
      makeClass({ id: 'b', class_date: '2026-09-01', start_time: '10:00' }),
      makeClass({ id: 'c', class_date: '2026-09-01', start_time: '09:00' }),
    ]
    const sorted = sortClassesByDateTime(rows)
    expect(sorted.map((c) => c.id)).toEqual(['c', 'b', 'a'])
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('groupByDay', () => {
  test('groups by date, sorted chronologically, then by start time', () => {
    const rows = [
      makeClass({ id: 'a', class_date: '2026-09-02', start_time: '17:00' }),
      makeClass({ id: 'b', class_date: '2026-09-01', start_time: '10:00' }),
      makeClass({ id: 'c', class_date: '2026-09-01', start_time: '09:00' }),
    ]
    const groups = groupByDay(rows)
    expect(groups.map((g) => g.classDate)).toEqual(['2026-09-01', '2026-09-02'])
    expect(groups[0].items.map((c) => c.id)).toEqual(['c', 'b'])
    expect(groups[1].items.map((c) => c.id)).toEqual(['a'])
  })

  test('does not mutate the input array', () => {
    const rows = [makeClass({ id: 'a', class_date: '2026-09-02' }), makeClass({ id: 'b', class_date: '2026-09-01' })]
    const before = rows.map((r) => r.id)
    groupByDay(rows)
    expect(rows.map((r) => r.id)).toEqual(before)
  })
})

describe('isUpcoming', () => {
  test('future date is upcoming', () => {
    expect(isUpcoming(makeClass({ class_date: '2099-01-01' }), '2026-09-10', '12:00')).toBe(true)
  })

  test('past date is not upcoming', () => {
    expect(isUpcoming(makeClass({ class_date: '2020-01-01' }), '2026-09-10', '12:00')).toBe(false)
  })

  test('today with future start time is upcoming', () => {
    expect(isUpcoming(makeClass({ class_date: '2026-09-10', start_time: '23:59' }), '2026-09-10', '12:00')).toBe(true)
  })

  test('today with past start time is not upcoming', () => {
    expect(isUpcoming(makeClass({ class_date: '2026-09-10', start_time: '00:00' }), '2026-09-10', '12:00')).toBe(false)
  })

  test('non-scheduled status is never upcoming', () => {
    expect(isUpcoming(makeClass({ class_date: '2099-01-01', status: 'completed' }), '2026-09-10', '12:00')).toBe(false)
    expect(isUpcoming(makeClass({ class_date: '2099-01-01', status: 'cancelled' }), '2026-09-10', '12:00')).toBe(false)
  })
})

describe('nextUpcoming', () => {
  test('picks the earliest upcoming class', () => {
    const rows = [
      makeClass({ id: 'a', class_date: '2099-01-02', start_time: '10:00' }),
      makeClass({ id: 'b', class_date: '2099-01-01', start_time: '10:00' }),
    ]
    expect(nextUpcoming(rows, '2026-09-10', '12:00')?.id).toBe('b')
  })

  test('returns null when none are upcoming', () => {
    const rows = [makeClass({ class_date: '2020-01-01' })]
    expect(nextUpcoming(rows, '2026-09-10', '12:00')).toBeNull()
  })

  test('returns null for empty input', () => {
    expect(nextUpcoming([], '2026-09-10', '12:00')).toBeNull()
  })
})

describe('dayHeading + shortDateLabel', () => {
  test('dayHeading returns uppercase UTC weekday', () => {
    // 2026-09-02 is a Wednesday
    expect(dayHeading('2026-09-02')).toBe('WEDNESDAY')
  })

  test('dayHeading returns empty for invalid date', () => {
    expect(dayHeading('not-a-date')).toBe('')
  })

  test('shortDateLabel returns a numeric + short-month form', () => {
    expect(shortDateLabel('2026-09-02')).toBe('2 Sep')
  })

  test('shortDateLabel falls back to the raw string when invalid', () => {
    expect(shortDateLabel('nope')).toBe('nope')
  })
})

describe('formatTime + durationLabel', () => {
  test('formatTime renders 12h clock without a trailing :00', () => {
    expect(formatTime('17:00')).toBe('5 PM')
    expect(formatTime('09:30')).toBe('9:30 AM')
    expect(formatTime('00:00')).toBe('12 AM')
    expect(formatTime('12:00')).toBe('12 PM')
  })

  test('formatTime passes through non-HH:MM strings', () => {
    expect(formatTime('tbd')).toBe('tbd')
  })

  test('durationLabel composes hours and minutes', () => {
    expect(durationLabel('10:00', '11:00')).toBe('1 hr')
    expect(durationLabel('10:00', '11:30')).toBe('1 hr 30 min')
    expect(durationLabel('10:00', '10:45')).toBe('45 min')
  })

  test('durationLabel returns empty for invalid/zero spans', () => {
    expect(durationLabel('10:00', '10:00')).toBe('')
    expect(durationLabel('10:00', '09:00')).toBe('')
    expect(durationLabel('tbd', '11:00')).toBe('')
  })
})