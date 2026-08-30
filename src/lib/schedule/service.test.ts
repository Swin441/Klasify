import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  ScheduleNotFoundError,
  ScheduleValidationError,
  buildOccurrenceDates,
  cancelScheduledClass,
  createRecurringSchedule,
  createScheduledClass,
  getScheduledClass,
  getTodaySchedule,
  listSchedule,
  startAttendanceForClass,
  updateScheduledClass,
} from './service'

/**
 * Minimal Supabase query-builder mock mirroring the FIFO pattern used
 * by src/lib/attendance/service.test.ts. Each table maps to a FIFO
 * queue of results; every terminal operation consumes the next entry.
 */
type QueryResult = { data: unknown; error: { message: string } | null }

const ok = (data: unknown): QueryResult => ({ data, error: null })

function makeDb(tables: Record<string, QueryResult | QueryResult[]>): SupabaseClient {
  const queues = new Map<string, QueryResult[]>()
  for (const [table, cfg] of Object.entries(tables)) {
    queues.set(table, Array.isArray(cfg) ? [...cfg] : [cfg])
  }

  const next = (table: string): QueryResult => {
    const queue = queues.get(table) ?? []
    return queue.length > 0 ? (queue.shift() as QueryResult) : ok(null)
  }

  function builder(table: string) {
    const b = {
      from: (t: string) => builder(t),
      select: () => builder(table),
      eq: () => builder(table),
      gte: () => builder(table),
      lte: () => builder(table),
      in: () => builder(table),
      insert: () => builder(table),
      update: () => builder(table),
      order: () => builder(table),
      maybeSingle: () => Promise.resolve(next(table)),
      single: () => Promise.resolve(next(table)),
      then: (
        resolve: (value: QueryResult) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => Promise.resolve(next(table)).then(resolve, reject),
    }
    return Object.assign(b as object, { then: b.then })
  }

  return { from: (t: string) => builder(t) } as unknown as SupabaseClient
}

const ACCOUNT_ID = 'acc-1'
const USER_ID = '22222222-2222-4222-8222-222222222222'
const BATCH_ID = '33333333-3333-4333-8333-333333333333'
const CLASS_ID = '44444444-4444-4444-8444-444444444444'
const CLASS_ROW = {
  id: CLASS_ID,
  account_id: ACCOUNT_ID,
  batch_id: BATCH_ID,
  class_date: '2026-09-10',
  start_time: '17:00',
  end_time: '18:00',
  title: null,
  subject: 'Mathematics',
  topic: null,
  instructor: null,
  location: null,
  notes: null,
  status: 'scheduled',
  attendance_session_id: null,
  created_at: '2026-09-01T00:00:00Z',
  updated_at: '2026-09-01T00:00:00Z',
  batch: { id: BATCH_ID, name: 'Class 10 Math', course_id: 'c1', course: { id: 'c1', name: 'Math' } },
}
const validInput = {
  batch_id: BATCH_ID,
  class_date: '2026-09-10',
  start_time: '17:00',
  end_time: '18:00',
}

describe('createScheduledClass', () => {
  it('creates a single class', async () => {
    const db = makeDb({
      batches: ok({ id: BATCH_ID }),
      scheduled_classes: ok(CLASS_ROW),
    })
    const result = await createScheduledClass(db, ACCOUNT_ID, USER_ID, validInput)
    expect(result.id).toBe(CLASS_ID)
    expect(result.status).toBe('scheduled')
  })

  it('creates a class with optional metadata incl. location', async () => {
    const db = makeDb({
      batches: ok({ id: BATCH_ID }),
      scheduled_classes: ok({ ...CLASS_ROW, location: 'Room 2' }),
    })
    const result = await createScheduledClass(db, ACCOUNT_ID, USER_ID, {
      ...validInput,
      location: '  Room 2  ',
    })
    expect(result.id).toBe(CLASS_ID)
    expect(result.location).toBe('Room 2')
  })

  it('throws ScheduleValidationError for a foreign batch', async () => {
    const db = makeDb({ batches: ok(null) })
    await expect(
      createScheduledClass(db, ACCOUNT_ID, USER_ID, validInput),
    ).rejects.toThrow(ScheduleValidationError)
  })

  it('throws ScheduleValidationError for invalid input', async () => {
    const db = makeDb({})
    await expect(
      createScheduledClass(db, ACCOUNT_ID, USER_ID, { ...validInput, start_time: '25:00' }),
    ).rejects.toThrow(ScheduleValidationError)
  })
})

describe('createRecurringSchedule', () => {
  it('creates recurring classes for selected weekdays', async () => {
    const db = makeDb({
      batches: ok({ id: BATCH_ID }),
      // First read = existing-occurrence check; second = insert result.
      scheduled_classes: [ok(null), ok(null)],
    })
    const result = await createRecurringSchedule(db, ACCOUNT_ID, USER_ID, {
      batch_id: BATCH_ID,
      start_date: '2026-09-01',
      end_date: '2026-09-14',
      weekdays: ['monday', 'wednesday', 'friday'],
      start_time: '17:00',
      end_time: '18:00',
    })
    // Sep 2026: 1st is Tue. M/W/F between 1st and 14th.
    expect(result.created).toBeGreaterThan(0)
  })

  it('skips occurrences that already exist (idempotent re-run)', async () => {
    // M/W/F between 2026-09-01 and 2026-09-14: 2, 4, 7, 9, 11, 14.
    const db = makeDb({
      batches: ok({ id: BATCH_ID }),
      scheduled_classes: [
        ok([{ class_date: '2026-09-02' }, { class_date: '2026-09-04' }]),
        ok(null),
      ],
    })
    const result = await createRecurringSchedule(db, ACCOUNT_ID, USER_ID, {
      batch_id: BATCH_ID,
      start_date: '2026-09-01',
      end_date: '2026-09-14',
      weekdays: ['monday', 'wednesday', 'friday'],
      start_time: '17:00',
      end_time: '18:00',
    })
    expect(result.created).toBe(4)
  })

  it('reports created 0 when every occurrence already exists', async () => {
    const db = makeDb({
      batches: ok({ id: BATCH_ID }),
      // Only the existing-occurrence read is consumed; no insert happens.
      scheduled_classes: [
        ok([
          { class_date: '2026-09-02' },
          { class_date: '2026-09-04' },
          { class_date: '2026-09-07' },
          { class_date: '2026-09-09' },
          { class_date: '2026-09-11' },
          { class_date: '2026-09-14' },
        ]),
      ],
    })
    const result = await createRecurringSchedule(db, ACCOUNT_ID, USER_ID, {
      batch_id: BATCH_ID,
      start_date: '2026-09-01',
      end_date: '2026-09-14',
      weekdays: ['monday', 'wednesday', 'friday'],
      start_time: '17:00',
      end_time: '18:00',
    })
    expect(result.created).toBe(0)
  })

  it('surfaces a cap-exceeded recurring schedule as a validation error', async () => {
    const db = makeDb({ batches: ok({ id: BATCH_ID }) })
    await expect(
      createRecurringSchedule(db, ACCOUNT_ID, USER_ID, {
        batch_id: BATCH_ID,
        start_date: '2026-01-01',
        end_date: '2027-12-31',
        weekdays: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'],
        start_time: '17:00',
        end_time: '18:00',
      }),
    ).rejects.toThrow(ScheduleValidationError)
  })

  it('builds correct occurrence dates for selected weekdays', () => {
    const dates = buildOccurrenceDates('2026-09-01', '2026-09-07', ['monday'])
    expect(dates).toEqual(['2026-09-07'])
  })
})

describe('listSchedule / getTodaySchedule', () => {
  it('lists classes and applies filters', async () => {
    const db = makeDb({ scheduled_classes: ok([CLASS_ROW]) })
    const rows = await listSchedule(db, ACCOUNT_ID, { date: '2026-09-10' })
    expect(rows).toHaveLength(1)
    expect(rows[0].id).toBe(CLASS_ID)
  })

  it('returns today schedule rows', async () => {
    const early = { ...CLASS_ROW, id: 'a', start_time: '09:00' }
    const late = { ...CLASS_ROW, id: 'b', start_time: '17:00' }
    const db = makeDb({ scheduled_classes: ok([late, early]) })
    const rows = await getTodaySchedule(db, ACCOUNT_ID, '2026-09-10')
    // Ordering is applied by the database (`.order()`); the service
    // passes rows through. Client-side re-sorting is tested separately
    // in ui.test.ts.
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.id)).toEqual(['b', 'a'])
  })
})

describe('getScheduledClass', () => {
  it('returns a class in the account', async () => {
    const db = makeDb({ scheduled_classes: ok(CLASS_ROW) })
    const row = await getScheduledClass(db, ACCOUNT_ID, CLASS_ID)
    expect(row.id).toBe(CLASS_ID)
  })

  it('throws ScheduleNotFoundError for a foreign/unknown class', async () => {
    const db = makeDb({ scheduled_classes: ok(null) })
    await expect(getScheduledClass(db, ACCOUNT_ID, CLASS_ID)).rejects.toThrow(
      ScheduleNotFoundError,
    )
  })
})

describe('updateScheduledClass', () => {
  it('updates metadata and status', async () => {
    const db = makeDb({
      scheduled_classes: [ok(CLASS_ROW), ok({ ...CLASS_ROW, status: 'completed' })],
    })
    const row = await updateScheduledClass(db, ACCOUNT_ID, CLASS_ID, {
      status: 'completed',
      topic: 'Quadratic Equations',
    })
    expect(row.status).toBe('completed')
  })

  it('rejects an invalid status transition', async () => {
    const db = makeDb({
      scheduled_classes: ok({ ...CLASS_ROW, status: 'cancelled' }),
    })
    await expect(
      updateScheduledClass(db, ACCOUNT_ID, CLASS_ID, { status: 'completed' }),
    ).rejects.toThrow(ScheduleValidationError)
  })

  it('moves a class to another batch in the account', async () => {
    const NEW_BATCH = '55555555-5555-4555-8555-555555555555'
    const db = makeDb({
      scheduled_classes: [ok(CLASS_ROW), ok({ ...CLASS_ROW, batch_id: NEW_BATCH })],
      batches: ok({ id: NEW_BATCH }),
    })
    const row = await updateScheduledClass(db, ACCOUNT_ID, CLASS_ID, {
      batch_id: NEW_BATCH,
    })
    expect(row.batch_id).toBe(NEW_BATCH)
  })

  it('rejects a move to a foreign batch', async () => {
    const NEW_BATCH = '55555555-5555-4555-8555-555555555555'
    const db = makeDb({
      scheduled_classes: ok(CLASS_ROW),
      batches: ok(null),
    })
    await expect(
      updateScheduledClass(db, ACCOUNT_ID, CLASS_ID, { batch_id: NEW_BATCH }),
    ).rejects.toThrow(ScheduleValidationError)
  })

  it('rejects an invalid batch id on update', async () => {
    const db = makeDb({ scheduled_classes: ok(CLASS_ROW) })
    await expect(
      updateScheduledClass(db, ACCOUNT_ID, CLASS_ID, { batch_id: 'not-a-uuid' }),
    ).rejects.toThrow(ScheduleValidationError)
  })
})

describe('cancelScheduledClass', () => {
  it('cancels a scheduled class via status transition', async () => {
    const db = makeDb({
      scheduled_classes: [ok(CLASS_ROW), ok({ ...CLASS_ROW, status: 'cancelled' })],
    })
    const row = await cancelScheduledClass(db, ACCOUNT_ID, CLASS_ID)
    expect(row.status).toBe('cancelled')
  })

  it('rejects cancelling an already-cancelled class', async () => {
    const db = makeDb({ scheduled_classes: ok({ ...CLASS_ROW, status: 'cancelled' }) })
    await expect(cancelScheduledClass(db, ACCOUNT_ID, CLASS_ID)).rejects.toThrow(
      ScheduleValidationError,
    )
  })
})

describe('startAttendanceForClass', () => {
  it('links an existing attendance session idempotently', async () => {
    const linked = { ...CLASS_ROW, attendance_session_id: 'session-1' }
    const db = makeDb({ scheduled_classes: ok(linked) })
    const result = await startAttendanceForClass(db, ACCOUNT_ID, USER_ID, CLASS_ID)
    expect(result).toEqual({
      sessionId: 'session-1',
      alreadyLinked: true,
      batchId: BATCH_ID,
      classDate: '2026-09-10',
    })
  })

  it('creates a session when none exists and links it', async () => {
    const db = makeDb({
      scheduled_classes: [ok(CLASS_ROW), ok({ ...CLASS_ROW, attendance_session_id: 'session-new' })],
      attendance_sessions: [ok(null), ok({ id: 'session-new' })],
    })
    const result = await startAttendanceForClass(db, ACCOUNT_ID, USER_ID, CLASS_ID)
    expect(result.alreadyLinked).toBe(false)
    expect(result.sessionId).toBe('session-new')
  })

  it('rejects attendance for a cancelled class', async () => {
    const db = makeDb({ scheduled_classes: ok({ ...CLASS_ROW, status: 'cancelled' }) })
    await expect(
      startAttendanceForClass(db, ACCOUNT_ID, USER_ID, CLASS_ID),
    ).rejects.toThrow(ScheduleValidationError)
  })
})
