import { describe, expect, it } from 'vitest'
import {
  RECURRING_MAX_CLASSES,
  WEEKDAYS,
  countRecurringOccurrences,
  isAllowedTransition,
  validateCancellable,
  validateClassDate,
  validateRecurringCap,
  validateRecurringInput,
  validateScheduleClassInput,
  validateScheduleStatus,
  validateStatusTransition,
  validateTime,
  validateTimeRange,
} from './validation'

const BATCH = '11111111-1111-4111-8111-111111111111'

describe('validateScheduleClassInput - single class', () => {
  it('accepts a valid single class', () => {
    expect(
      validateScheduleClassInput({
        batch_id: BATCH,
        class_date: '2026-09-10',
        start_time: '17:00',
        end_time: '18:00',
      }),
    ).toBeNull()
  })

  it('accepts optional metadata fields', () => {
    expect(
      validateScheduleClassInput({
        batch_id: BATCH,
        class_date: '2026-09-10',
        start_time: '09:00',
        end_time: '10:30',
        title: 'Foundation',
        subject: 'Indian Polity',
        topic: 'Fundamental Rights',
        instructor: 'Dr. Rao',
        notes: 'Bring the textbook',
      }),
    ).toBeNull()
  })

  it('accepts an optional room/location', () => {
    expect(
      validateScheduleClassInput({
        batch_id: BATCH,
        class_date: '2026-09-10',
        start_time: '09:00',
        end_time: '10:30',
        location: 'Room 2',
      }),
    ).toBeNull()
  })

  it('treats a whitespace-only location as absent', () => {
    expect(
      validateScheduleClassInput({
        batch_id: BATCH,
        class_date: '2026-09-10',
        start_time: '09:00',
        end_time: '10:30',
        location: '   ',
      }),
    ).toBeNull()
  })

  it('rejects an over-long location', () => {
    expect(
      validateScheduleClassInput({
        batch_id: BATCH,
        class_date: '2026-09-10',
        start_time: '09:00',
        end_time: '10:30',
        location: 'x'.repeat(201),
      }),
    ).toBe('location must be 200 characters or fewer')
  })

  it('accepts an explicit valid status', () => {
    expect(
      validateScheduleClassInput({
        batch_id: BATCH,
        class_date: '2026-09-10',
        start_time: '17:00',
        end_time: '18:00',
        status: 'scheduled',
      }),
    ).toBeNull()
  })

  it('rejects an invalid batch ID', () => {
    const err = validateScheduleClassInput({
      batch_id: 'not-a-uuid',
      class_date: '2026-09-10',
      start_time: '17:00',
      end_time: '18:00',
    })
    expect(err).toBe('batch is required')
  })

  it('rejects a missing batch ID', () => {
    expect(
      validateScheduleClassInput({ class_date: '2026-09-10', start_time: '17:00', end_time: '18:00' }),
    ).toBe('batch is required')
  })

  it('rejects a missing date', () => {
    expect(
      validateScheduleClassInput({ batch_id: BATCH, start_time: '17:00', end_time: '18:00' }),
    ).toBe('class date is required')
  })

  it('rejects an invalid date', () => {
    expect(
      validateScheduleClassInput({
        batch_id: BATCH,
        class_date: '2026-13-45',
        start_time: '17:00',
        end_time: '18:00',
      }),
    ).toBe('class date must be a valid date')
  })

  it('rejects an invalid start time', () => {
    expect(
      validateScheduleClassInput({
        batch_id: BATCH,
        class_date: '2026-09-10',
        start_time: '25:99',
        end_time: '18:00',
      }),
    ).toBe('start time must be a valid time')
  })

  it('rejects start at or after end time', () => {
    expect(
      validateScheduleClassInput({
        batch_id: BATCH,
        class_date: '2026-09-10',
        start_time: '18:00',
        end_time: '18:00',
      }),
    ).toBe('end time must be after the start time')
  })

  it('rejects end time before start time', () => {
    expect(
      validateScheduleClassInput({
        batch_id: BATCH,
        class_date: '2026-09-10',
        start_time: '19:00',
        end_time: '18:00',
      }),
    ).toBe('end time must be after the start time')
  })

  it('rejects an invalid status', () => {
    expect(
      validateScheduleClassInput({
        batch_id: BATCH,
        class_date: '2026-09-10',
        start_time: '17:00',
        end_time: '18:00',
        status: 'hidden',
      }),
    ).toBe('status must be scheduled, completed, or cancelled')
  })

  it('rejects over-long optional text', () => {
    expect(
      validateScheduleClassInput({
        batch_id: BATCH,
        class_date: '2026-09-10',
        start_time: '17:00',
        end_time: '18:00',
        title: 'x'.repeat(201),
      }),
    ).toBe('title must be 200 characters or fewer')
  })

  it('rejects a missing payload', () => {
    expect(validateScheduleClassInput(null)).toBe('input is missing')
  })
})

describe('time and date validators', () => {
  it('rejects non-HH:MM time', () => {
    expect(validateTime('5pm', 'start time')).toBe('start time must be HH:MM')
  })

  it('rejects an impossible clock time', () => {
    expect(validateTime('24:00', 'start time')).toBe('start time must be a valid time')
  })

  it('rejects missing time', () => {
    expect(validateTime('', 'end time')).toBe('end time is required')
  })

  it('validates a clean time', () => {
    expect(validateTime('09:05', 'start time')).toBeNull()
  })

  it('validates a time range', () => {
    expect(validateTimeRange('17:00', '18:30')).toBeNull()
  })

  it('rejects an inverted time range', () => {
    expect(validateTimeRange('18:30', '17:00')).toBe('end time must be after the start time')
  })

  it('rejects an equal time range', () => {
    expect(validateTimeRange('17:00', '17:00')).toBe('end time must be after the start time')
  })

  it('validates a class date', () => {
    expect(validateClassDate('2026-09-10')).toBeNull()
    expect(validateClassDate('2026-02-30')).toBe('class date must be a valid date')
    expect(validateClassDate('10-09-2026')).toBe('class date must be YYYY-MM-DD')
  })
})

describe('status lifecycle', () => {
  it('accepts a valid status', () => {
    expect(validateScheduleStatus('scheduled')).toBeNull()
    expect(validateScheduleStatus('cancelled')).toBeNull()
  })

  it('rejects an invalid status', () => {
    expect(validateScheduleStatus('ghost')).toBe('status must be scheduled, completed, or cancelled')
  })

  it('allows the documented transitions', () => {
    expect(isAllowedTransition('scheduled', 'completed')).toBe(true)
    expect(isAllowedTransition('scheduled', 'cancelled')).toBe(true)
    expect(isAllowedTransition('completed', 'scheduled')).toBe(true)
    expect(isAllowedTransition('cancelled', 'scheduled')).toBe(true)
  })

  it('rejects a backwards transition', () => {
    expect(isAllowedTransition('cancelled', 'completed')).toBe(false)
    expect(validateStatusTransition('cancelled', 'completed')).toMatch(/cannot change status/)
  })

  it('allows a no-op status update', () => {
    expect(validateStatusTransition('scheduled', 'scheduled')).toBeNull()
  })

  it('allows cancelling a scheduled/completed class', () => {
    expect(validateCancellable('scheduled')).toBeNull()
    expect(validateCancellable('completed')).toBeNull()
  })

  it('rejects cancelling an already-cancelled class', () => {
    expect(validateCancellable('cancelled')).toBe('this class is already cancelled')
  })
})

describe('recurring schedule validation', () => {
  it('accepts a valid recurring input', () => {
    expect(
      validateRecurringInput({
        batch_id: BATCH,
        start_date: '2026-09-01',
        end_date: '2026-10-31',
        weekdays: ['monday', 'wednesday', 'friday'],
        start_time: '17:00',
        end_time: '18:00',
      }),
    ).toBeNull()
  })

  it('rejects a recurring input with no weekdays', () => {
    expect(
      validateRecurringInput({
        batch_id: BATCH,
        start_date: '2026-09-01',
        end_date: '2026-10-31',
        weekdays: [],
        start_time: '17:00',
        end_time: '18:00',
      }),
    ).toBe('select at least one weekday')
  })

  it('rejects missing weekdays', () => {
    expect(
      validateRecurringInput({
        batch_id: BATCH,
        start_date: '2026-09-01',
        end_date: '2026-10-31',
        start_time: '17:00',
        end_time: '18:00',
      }),
    ).toBe('select at least one weekday')
  })

  it('rejects an invalid weekday value', () => {
    expect(
      validateRecurringInput({
        batch_id: BATCH,
        start_date: '2026-09-01',
        end_date: '2026-10-31',
        weekdays: ['mondai'],
        start_time: '17:00',
        end_time: '18:00',
      }),
    ).toBe('weekday must be one of: monday..sunday')
  })

  it('rejects end date before start date', () => {
    expect(
      validateRecurringInput({
        batch_id: BATCH,
        start_date: '2026-10-31',
        end_date: '2026-09-01',
        weekdays: ['monday'],
        start_time: '17:00',
        end_time: '18:00',
      }),
    ).toBe('end date must be on or after the start date')
  })

  it('rejects inverted times', () => {
    expect(
      validateRecurringInput({
        batch_id: BATCH,
        start_date: '2026-09-01',
        end_date: '2026-10-31',
        weekdays: ['monday'],
        start_time: '19:00',
        end_time: '18:00',
      }),
    ).toBe('end time must be after the start time')
  })

  it('rejects missing batch', () => {
    expect(
      validateRecurringInput({
        start_date: '2026-09-01',
        end_date: '2026-10-31',
        weekdays: ['monday'],
        start_time: '17:00',
        end_time: '18:00',
      }),
    ).toBe('batch is required')
  })

  it('accepts an optional location', () => {
    expect(
      validateRecurringInput({
        batch_id: BATCH,
        start_date: '2026-09-01',
        end_date: '2026-10-31',
        weekdays: ['monday'],
        start_time: '17:00',
        end_time: '18:00',
        location: 'Room 3 · Online',
      }),
    ).toBeNull()
  })

  it('rejects an over-long location', () => {
    expect(
      validateRecurringInput({
        batch_id: BATCH,
        start_date: '2026-09-01',
        end_date: '2026-10-31',
        weekdays: ['monday'],
        start_time: '17:00',
        end_time: '18:00',
        location: 'x'.repeat(201),
      }),
    ).toBe('location must be 200 characters or fewer')
  })
})

describe('recurring occurrence counting and cap', () => {
  it('counts occurrences across weekdays', () => {
    // Sep 2026: 1st is a Tuesday. M/W/F weekdays in September.
    const count = countRecurringOccurrences(
      '2026-09-01',
      '2026-09-30',
      ['monday', 'wednesday', 'friday'],
    )
    // 13 weekdays (M/W/F) in Sep 2026.
    expect(count).toBe(13)
  })

  it('counts a single weekday', () => {
    // Sep 2026 has 4 Mondays (7, 14, 21, 28).
    expect(countRecurringOccurrences('2026-09-01', '2026-09-30', ['monday'])).toBe(4)
  })

  it('returns zero for an inverted range', () => {
    expect(countRecurringOccurrences('2026-10-31', '2026-09-01', ['monday'])).toBe(0)
  })

  it('returns zero for no weekdays', () => {
    expect(countRecurringOccurrences('2026-09-01', '2026-09-30', [])).toBe(0)
  })

  it('accepts a count within the cap', () => {
    expect(validateRecurringCap(24)).toBeNull()
  })

  it('rejects a count exceeding the cap', () => {
    const err = validateRecurringCap(RECURRING_MAX_CLASSES + 1)
    expect(err).toMatch(/exceeding the limit of/)
  })

  it('rejects a non-positive count', () => {
    expect(validateRecurringCap(0)).toMatch(/no classes would be created/)
  })

  it('exports a valid weekday list', () => {
    expect(WEEKDAYS).toHaveLength(7)
  })
})
