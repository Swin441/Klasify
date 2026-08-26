// ============================================================
// Unit tests for src/lib/intelligence/service.ts.
//
// Uses the same hand-rolled Supabase query-builder mock style as
// src/lib/fees/service.test.ts: each table maps to a FIFO queue of
// results consumed by terminal operations, extended with:
//   * recorded filter chains per table (account-scoping assertions),
//   * head-count results ({ count } on the query result),
//   * conditional wave-2 queues (records/results/batches) that are
//     only consumed when the period actually contains sessions/exams.
//
// Tests assert BUSINESS BEHAVIOUR — aggregation correctness,
// deterministic attention rules, time-scope separation, empty-institute
// safety — not mock call counts.
// ============================================================

import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  computePeriodWindow,
  FEE_ESCALATION_DAYS,
  getInstituteOverview,
} from './service'

// ------------------------------------------------------------
// Mock infrastructure
// ------------------------------------------------------------

type QueryResult = {
  data: unknown
  error: { message: string } | null
  count?: number
}

const ok = (data: unknown, count?: number): QueryResult => ({
  data,
  error: null,
  ...(count === undefined ? {} : { count }),
})

interface FilterCall {
  table: string
  method: string
  args: unknown[]
}

/**
 * FIFO-per-table Supabase client double. Filter methods are recorded
 * so tests can prove every query is account-scoped.
 */
function makeDb(
  tables: Record<string, QueryResult[]>,
): SupabaseClient & { __filters: FilterCall[] } {
  const queues = new Map<string, QueryResult[]>()
  for (const [table, cfg] of Object.entries(tables)) {
    queues.set(table, [...cfg])
  }
  const filters: FilterCall[] = []

  const next = (table: string): QueryResult => {
    const queue = queues.get(table) ?? []
    return queue.length > 0 ? (queue.shift() as QueryResult) : ok(null)
  }

  interface FakeBuilder {
    from: (t: string) => FakeBuilder
    select: (...a: unknown[]) => FakeBuilder
    eq: (c: string, v: unknown) => FakeBuilder
    in: (c: string, v: unknown) => FakeBuilder
    gte: (c: string, v: unknown) => FakeBuilder
    lte: (c: string, v: unknown) => FakeBuilder
    lt: (c: string, v: unknown) => FakeBuilder
    order: (c: string, o?: unknown) => FakeBuilder
    limit: (n: number) => FakeBuilder
    maybeSingle: () => Promise<QueryResult>
    single: () => Promise<QueryResult>
    then: (
      resolve: (value: QueryResult) => unknown,
      reject?: (reason: unknown) => unknown,
    ) => Promise<unknown>
  }

  function builder(table: string): FakeBuilder {
    const record = (method: string, args: unknown[]): void => {
      filters.push({ table, method, args })
    }
    const b = {
      from: (t: string) => builder(t),
      select: (...a: unknown[]) => {
        record('select', a)
        return builder(table)
      },
      eq: (c: string, v: unknown) => {
        record('eq', [c, v])
        return builder(table)
      },
      in: (c: string, v: unknown) => {
        record('in', [c, v])
        return builder(table)
      },
      gte: (c: string, v: unknown) => {
        record('gte', [c, v])
        return builder(table)
      },
      lte: (c: string, v: unknown) => {
        record('lte', [c, v])
        return builder(table)
      },
      lt: (c: string, v: unknown) => {
        record('lt', [c, v])
        return builder(table)
      },
      order: (c: string, o?: unknown) => {
        record('order', [c, o])
        return builder(table)
      },
      limit: (n: number) => {
        record('limit', [n])
        return builder(table)
      },
      maybeSingle: () => Promise.resolve(next(table)),
      single: () => Promise.resolve(next(table)),
    }
    // Awaitable list / head-count queries.
    return Object.assign(b as object, {
      then: (
        resolve: (value: QueryResult) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => Promise.resolve(next(table)).then(resolve, reject),
    }) as FakeBuilder
  }

  const client = {
    from: (t: string) => builder(t),
  }
  return Object.assign(client as object, {
    __filters: filters,
  }) as unknown as SupabaseClient & { __filters: FilterCall[] }
}

const filtersOf = (
  db: ReturnType<typeof makeDb>,
  table: string,
): FilterCall[] => db.__filters.filter((f) => f.table === table)

// ------------------------------------------------------------
// Fixtures — fixed clock makes every boundary explicit
// ------------------------------------------------------------

const ACCOUNT_ID = 'acc-1'
const BATCH_ID = '11111111-1111-4111-8111-000000000001'
const SESS_1 = '22222222-2222-4222-8222-000000000001'
const ADM_1 = '33333333-3333-4333-8333-000000000001'
const ADM_2 = '33333333-3333-4333-8333-000000000002'
const EXAM_1 = '44444444-4444-4444-8444-000000000001'

/** 2026-08-26 10:00 UTC — mid-day, so day-boundary math is visible. */
const NOW = new Date('2026-08-26T10:00:00.000Z')
// 30d window ending NOW: startKey 2026-07-28 … endKey 2026-08-26.
const WINDOW = computePeriodWindow(NOW, 30)

/** Full empty-account table map — tests override only what they need. */
function baseTables(): Record<string, QueryResult[]> {
  return {
    admissions: [ok([])],
    automation_rules: [ok([])],
    attendance_sessions: [ok([])],
    payments: [ok([])],
    exam_events: [ok([])],
    // Wave order: pending, overdue, completedInRange, failedSends,
    // then the recent-completed list for the activity feed.
    automation_follow_ups: [
      ok(null, 0),
      ok(null, 0),
      ok(null, 0),
      ok(null, 0),
      ok([]),
    ],
    automation_executions: [ok(null, 0)],
    // Conditional wave-2 tables start empty (never queried when the
    // corresponding wave-1 list is empty).
    attendance_records: [],
    exam_event_results: [],
    batches: [],
  }
}

interface AdmissionOverrides {
  id?: string
  status?: string
  admission_date?: string
  total_fee?: string
  amount_paid?: string
  payment_status?: string
  batch_id?: string | null
  created_at?: string
  contact_name?: string | null
  batch_name?: string | null
}

function admissionRow(o: AdmissionOverrides = {}): Record<string, unknown> {
  return {
    id: o.id ?? ADM_1,
    status: o.status ?? 'admitted',
    admission_date: o.admission_date ?? '2026-08-01',
    total_fee: o.total_fee ?? '10000.00',
    amount_paid: o.amount_paid ?? '4000.00',
    payment_status: o.payment_status ?? 'partial',
    batch_id: o.batch_id === undefined ? BATCH_ID : o.batch_id,
    created_at: o.created_at ?? '2026-08-01T05:00:00.000Z',
    contact: [
      { name: o.contact_name === undefined ? 'Amit Kumar' : o.contact_name },
    ],
    batch: [{ name: o.batch_name === undefined ? 'Morning A' : o.batch_name }],
  }
}

function sessionRow(
  o: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    id: SESS_1,
    batch_id: BATCH_ID,
    attendance_date: '2026-08-20',
    ...o,
  }
}

function recordRow(
  o: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    session_id: SESS_1,
    admission_id: ADM_1,
    status: 'present',
    ...o,
  }
}

// ------------------------------------------------------------
// Account scoping & isolation
// ------------------------------------------------------------

describe('account scoping', () => {
  it('scopes every wave-1 query with an explicit account_id filter', async () => {
    const tables = baseTables()
    tables.attendance_sessions = [ok([sessionRow()])]
    tables.attendance_records = [ok([recordRow()])]
    const db = makeDb(tables)

    await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    for (const table of [
      'admissions',
      'automation_rules',
      'attendance_sessions',
      'payments',
      'exam_events',
      'automation_follow_ups',
      'automation_executions',
      'attendance_records',
    ]) {
      const eqCalls = filtersOf(db, table).filter(
        (f) => f.method === 'eq' && f.args[0] === 'account_id',
      )
      expect(eqCalls.length, `${table} must be account-scoped`).toBeGreaterThan(0)
      for (const call of eqCalls) {
        expect(call.args[1]).toBe(ACCOUNT_ID)
      }
    }
  })

  it('never accepts an account id from options — the session is the only source', async () => {
    // The service signature takes accountId as its 2nd positional arg
    // and nothing else; a different caller id changes every filter.
    const db = makeDb(baseTables())
    await getInstituteOverview(db, 'acc-other', { now: NOW })
    const scoped = db.__filters.filter(
      (f) => f.method === 'eq' && f.args[0] === 'account_id',
    )
    expect(scoped.length).toBeGreaterThan(0)
    for (const call of scoped) {
      expect(call.args[1]).toBe('acc-other')
    }
  })
})

// ------------------------------------------------------------
// Empty institute
// ------------------------------------------------------------

describe('empty institute', () => {
  it('returns a coherent all-zero snapshot that renders safely', async () => {
    const db = makeDb(baseTables())
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, {
      range: '30d',
      now: NOW,
    })

    expect(snapshot.students.active).toBe(0)
    expect(snapshot.students.cancelled).toBe(0)
    expect(snapshot.students.newInRange).toBe(0)
    expect(snapshot.students.lowAttendance).toBe(0)
    expect(snapshot.students.noActivity).toBe(0)

    expect(snapshot.attendance.percentage).toBeNull() // never a fake 0%
    expect(snapshot.attendance.total).toBe(0)
    expect(snapshot.attendance.daily).toHaveLength(30) // zero-filled chart

    expect(snapshot.fees.expectedTotal).toBe(0)
    expect(snapshot.fees.outstanding).toBe(0)
    expect(snapshot.fees.collectionRate).toBeNull() // divide-by-zero safe
    expect(snapshot.fees.collectedInRange).toBe(0)
    expect(snapshot.fees.recentPayments).toEqual([])
    expect(snapshot.fees.outstandingStudents).toEqual([])

    expect(snapshot.exams.conducted).toBe(0)
    expect(snapshot.exams.resultsRecorded).toBe(0)
    expect(snapshot.exams.averagePercentage).toBeNull()

    expect(snapshot.followUps.pending).toBe(0)
    expect(snapshot.followUps.overdue).toBe(0)
    expect(snapshot.followUps.completedInRange).toBe(0)
    expect(snapshot.followUps.failedSends).toBe(0)
    expect(snapshot.followUps.failedExecutionsInRange).toBe(0)

    expect(snapshot.attention).toEqual([])
    expect(snapshot.attentionStudents).toEqual([])
    expect(snapshot.activity).toEqual([])
    expect(snapshot.period.label).toBe('Last 30 days')
    expect(snapshot.period.start).toBe(WINDOW.startIso)
    expect(snapshot.period.end).toBe(NOW.toISOString())
  })
})

// ------------------------------------------------------------
// Student counts
// ------------------------------------------------------------

describe('student counts', () => {
  it('separates active vs cancelled vs new-in-range', async () => {
    const tables = baseTables()
    tables.admissions = [
      ok([
        admissionRow(), // active, in range
        admissionRow({
          id: ADM_2,
          status: 'cancelled',
          admission_date: '2026-08-10',
        }),
        admissionRow({
          id: '33333333-3333-4333-8333-000000000003',
          admission_date: '2026-05-01', // active but old
          created_at: '2026-05-01T05:00:00.000Z',
          contact_name: 'Old Student',
        }),
      ]),
    ]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    expect(snapshot.students.active).toBe(2)
    expect(snapshot.students.cancelled).toBe(1)
    expect(snapshot.students.newInRange).toBe(1)
  })

  it('includes the window start date and excludes the day before it', async () => {
    const tables = baseTables()
    tables.admissions = [
      ok([
        admissionRow({ id: ADM_1, admission_date: WINDOW.startKey }),
        admissionRow({
          id: ADM_2,
          admission_date: '2026-07-27', // one day before the window
        }),
      ]),
    ]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })
    expect(snapshot.students.newInRange).toBe(1)
  })
})

// ------------------------------------------------------------
// Attendance aggregation
// ------------------------------------------------------------

describe('attendance aggregation', () => {
  function attendanceTables(): Record<string, QueryResult[]> {
    const tables = baseTables()
    tables.admissions = [
      ok([admissionRow(), admissionRow({ id: ADM_2, contact_name: 'Neha' })]),
    ]
    tables.attendance_sessions = [ok([sessionRow()])]
    return tables
  }

  it('computes period percentage with late counting as attended', async () => {
    const tables = attendanceTables()
    // Two sessions on one date, 4 marks: 2 present, 1 late, 1 absent.
    tables.attendance_sessions = [
      ok([
        sessionRow(),
        sessionRow({ id: SESS_1 + '-b', attendance_date: '2026-08-20' }),
      ]),
    ]
    tables.attendance_records = [
      ok([
        recordRow(),
        recordRow({ status: 'late' }),
        recordRow({ admission_id: ADM_2 }),
        recordRow({ admission_id: ADM_2, status: 'absent' }),
      ]),
    ]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    expect(snapshot.attendance.total).toBe(4)
    expect(snapshot.attendance.present).toBe(2)
    expect(snapshot.attendance.late).toBe(1)
    expect(snapshot.attendance.absent).toBe(1)
    expect(snapshot.attendance.percentage).toBe(75) // (2 present + 1 late)/4
  })

  it('buckets daily marks onto their session dates, zero-filling quiet days', async () => {
    const tables = attendanceTables()
    tables.attendance_records = [ok([recordRow({ status: 'absent' })])]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    const aug20 = snapshot.attendance.daily.find((d) => d.date === '2026-08-20')
    expect(aug20).toEqual({ date: '2026-08-20', present: 0, late: 0, absent: 1 })
    const quietDay = snapshot.attendance.daily.find(
      (d) => d.date === '2026-08-01',
    )
    expect(quietDay).toEqual({ date: '2026-08-01', present: 0, late: 0, absent: 0 })
  })

  it('is division-safe when sessions exist but no marks were saved', async () => {
    const tables = attendanceTables()
    tables.attendance_records = [ok([])]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    expect(snapshot.attendance.total).toBe(0)
    expect(snapshot.attendance.percentage).toBeNull()
    expect(snapshot.students.lowAttendance).toBe(0)
  })
})

// ------------------------------------------------------------
// Fees & collections
// ------------------------------------------------------------

describe('fees intelligence', () => {
  it('sums canonical fee aggregates over ACTIVE admissions only', async () => {
    const tables = baseTables()
    tables.admissions = [
      ok([
        admissionRow(), // 10000 fee / 4000 paid
        admissionRow({
          id: ADM_2,
          total_fee: '5000.00',
          amount_paid: '5000.00',
          payment_status: 'paid',
        }),
        admissionRow({
          id: '33333333-3333-4333-8333-000000000003',
          status: 'cancelled',
          total_fee: '99999.00',
          amount_paid: '0.00',
        }),
      ]),
    ]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    expect(snapshot.fees.expectedTotal).toBe(15_000) // cancelled excluded
    expect(snapshot.fees.collectedTotal).toBe(9_000)
    expect(snapshot.fees.outstanding).toBe(6_000)
    expect(snapshot.fees.collectionRate).toBe(60)
  })

  it('is division-safe when no admission carries a fee', async () => {
    const tables = baseTables()
    tables.admissions = [
      ok([admissionRow({ total_fee: '0.00', amount_paid: '0.00' })]),
    ]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    expect(snapshot.fees.expectedTotal).toBe(0)
    expect(snapshot.fees.collectionRate).toBeNull()
  })

  it('takes collected-in-range from the payments ledger (period truth)', async () => {
    const tables = baseTables()
    tables.admissions = [ok([admissionRow()])]
    tables.payments = [
      ok([
        // Pre-sorted newest-first — mirrors what the ORDER BY returns
        // (the FIFO mock does not sort).
        {
          id: 'p2',
          admission_id: ADM_1,
          amount: '999.50',
          payment_date: '2026-08-21',
          payment_method: 'cash',
          created_at: '2026-08-21T09:00:00.000Z',
        },
        {
          id: 'p1',
          admission_id: ADM_1,
          amount: '1500.50',
          payment_date: '2026-08-20',
          payment_method: 'upi',
          created_at: '2026-08-20T09:00:00.000Z',
        },
      ]),
    ]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    // Ledger truth is independent of the admission's canonical mirror.
    expect(snapshot.fees.collectedInRange).toBe(2500)
    expect(snapshot.fees.recentPayments).toHaveLength(2)
    expect(snapshot.fees.recentPayments[0]).toEqual({
      id: 'p2',
      admissionId: ADM_1,
      studentName: 'Amit Kumar',
      amount: 999.5,
      paymentDate: '2026-08-21',
      method: 'cash',
    })
  })

  it('ranks outstanding students largest balance first, capped at five', async () => {
    const rows = Array.from({ length: 7 }, (_, i) =>
      admissionRow({
        id: `33333333-3333-4333-8333-00000000000${i + 1}`,
        total_fee: `${1000 * (i + 1)}.00`,
        amount_paid: '0.00',
        payment_status: 'pending',
      }),
    )
    const tables = baseTables()
    tables.admissions = [ok(rows)]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    expect(snapshot.fees.outstandingStudents).toHaveLength(5)
    expect(snapshot.fees.outstandingStudents[0].outstanding).toBe(7000)
    expect(snapshot.fees.outstandingStudents[4].outstanding).toBe(3000)
  })
})

// ------------------------------------------------------------
// Exam intelligence
// ------------------------------------------------------------

describe('exam intelligence', () => {
  function examTables(): Record<string, QueryResult[]> {
    const tables = baseTables()
    tables.admissions = [ok([admissionRow()])]
    tables.exam_events = [
      ok([
        {
          id: EXAM_1,
          name: 'Weekly Test 1',
          exam_date: '2026-08-18',
          status: 'completed',
          batch_id: BATCH_ID,
        },
      ]),
    ]
    tables.batches = [ok([{ id: BATCH_ID, name: 'Morning A' }])]
    return tables
  }

  it('averages per-student percentages once, excluding absentees and zero maximums', async () => {
    const tables = examTables()
    tables.exam_event_results = [
      ok([
        { exam_id: EXAM_1, absent: false, total_obtained: '50.00', total_maximum: '100.00' },
        { exam_id: EXAM_1, absent: false, total_obtained: '75.00', total_maximum: '100.00' },
        { exam_id: EXAM_1, absent: true, total_obtained: null, total_maximum: '100.00' },
        { exam_id: EXAM_1, absent: false, total_obtained: '0.00', total_maximum: '0.00' },
      ]),
    ]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    expect(snapshot.exams.conducted).toBe(1)
    expect(snapshot.exams.resultsRecorded).toBe(4)
    expect(snapshot.exams.absentCount).toBe(1)
    expect(snapshot.exams.averagePercentage).toBe(63) // mean(50,75)=62.5
    expect(snapshot.exams.recent[0].batchName).toBe('Morning A')
  })

  it('returns null average when exams ran but nothing is measurable', async () => {
    const tables = examTables()
    tables.exam_event_results = [
      ok([
        { exam_id: EXAM_1, absent: true, total_obtained: null, total_maximum: '100.00' },
      ]),
    ]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })
    expect(snapshot.exams.averagePercentage).toBeNull()
  })

  it('flags missing results as a low-priority attention issue', async () => {
    const tables = examTables()
    tables.exam_event_results = [ok([])]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    const issue = snapshot.attention.find((i) => i.key === 'exam_results_missing')
    expect(issue?.severity).toBe('low')
    expect(issue?.count).toBe(1)
    expect(issue?.href).toBe('/exams')
  })

  it('does NOT flag the exam issue when results exist', async () => {
    const tables = examTables()
    tables.exam_event_results = [
      ok([
        { exam_id: EXAM_1, absent: false, total_obtained: '80.00', total_maximum: '100.00' },
      ]),
    ]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })
    expect(
      snapshot.attention.some((i) => i.key === 'exam_results_missing'),
    ).toBe(false)
  })
})

// ------------------------------------------------------------
// Follow-up / automation health
// ------------------------------------------------------------

describe('follow-up intelligence', () => {
  it('aggregates the five indexed counts from the Phase 10 tables', async () => {
    const tables = baseTables()
    // Queue order: pending, overdue, completedInRange, failedSends,
    // then the recent-completed activity list.
    tables.automation_follow_ups = [
      ok(null, 4), // pending
      ok(null, 2), // overdue (due_at < now)
      ok(null, 7), // completed in range
      ok(null, 1), // failed sends among pending
      ok([
        {
          id: 'fu-1',
          title: 'Absence follow-up',
          trigger_type: 'attendance_absent',
          admission_id: ADM_1,
          completed_at: '2026-08-22T08:00:00.000Z',
        },
      ]),
    ]
    tables.automation_executions = [ok(null, 3)]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    expect(snapshot.followUps).toEqual({
      pending: 4,
      overdue: 2,
      completedInRange: 7,
      failedSends: 1,
      failedExecutionsInRange: 3,
    })
    expect(snapshot.activity.some((a) => a.kind === 'followup')).toBe(true)
  })

  it('surfaces overdue, failed-send and automation-failure issues', async () => {
    const tables = baseTables()
    tables.automation_follow_ups = [
      ok(null, 2),
      ok(null, 1),
      ok(null, 0),
      ok(null, 1),
      ok([]),
    ]
    tables.automation_executions = [ok(null, 2)]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    const byKey = new Map(snapshot.attention.map((i) => [i.key, i]))
    expect(byKey.get('followups_overdue')?.severity).toBe('medium')
    expect(byKey.get('whatsapp_failed_sends')?.severity).toBe('medium')
    expect(byKey.get('followups_pending')?.severity).toBe('low')
    expect(byKey.get('automation_failures')?.severity).toBe('low')
  })
})

// ------------------------------------------------------------
// Deterministic attention rules
// ------------------------------------------------------------

describe('attention rules', () => {
  function markedStudent(
    overrides: Record<string, unknown>,
    marks: Array<Record<string, unknown>>,
  ): Record<string, QueryResult[]> {
    const tables = baseTables()
    // Fully-paid admission so these tests isolate the ATTENDANCE rule
    // from the fee-outstanding rule (which would otherwise also list
    // this student and sort first).
    tables.admissions = [
      ok([
        admissionRow({
          amount_paid: '10000.00',
          payment_status: 'paid',
          ...overrides,
        }),
      ]),
    ]
    tables.attendance_sessions = [
      ok(marks.map((_, i) => sessionRow({ id: `${SESS_1}-${i}` }))),
    ]
    tables.attendance_records = [
      ok(
        marks.map((m, i) => recordRow({ ...m, session_id: `${SESS_1}-${i}` })),
      ),
    ]
    return tables
  }

  it('flags low attendance using the account threshold and minimum sample', async () => {
    // Threshold 50 from the enabled rule; student at 25% across 4 marks.
    const tables = markedStudent(
      {},
      [
        { status: 'present' },
        { status: 'absent' },
        { status: 'absent' },
        { status: 'absent' },
      ],
    )
    tables.automation_rules = [
      ok([{ rule_key: 'low_attendance', enabled: true, threshold: 50 }]),
    ]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    expect(snapshot.students.lowAttendance).toBe(1)
    expect(snapshot.attentionStudents[0].issue).toBe('low_attendance')
    expect(snapshot.attentionStudents[0].attendancePercentage).toBe(25)

    const issue = snapshot.attention.find((i) => i.key === 'low_attendance')
    expect(issue?.severity).toBe('high')
    expect(issue?.description).toContain('below 50%')
    expect(issue?.href).toBe('/students')
  })

  it('falls back to the 75% default when no rule row exists', async () => {
    // 60% across 5 marks — below default 75 but above a custom 50.
    const tables = markedStudent(
      {},
      [
        { status: 'present' },
        { status: 'present' },
        { status: 'present' },
        { status: 'absent' },
        { status: 'absent' },
      ],
    )
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })
    expect(snapshot.students.lowAttendance).toBe(1) // 60 < 75

    const withRuleDb = makeDb({
      ...tables,
      automation_rules: [
        ok([{ rule_key: 'low_attendance', enabled: true, threshold: 50 }]),
      ],
    })
    const withRule = await getInstituteOverview(withRuleDb, ACCOUNT_ID, {
      now: NOW,
    })
    expect(withRule.students.lowAttendance).toBe(0) // 60 >= custom 50
  })

  it('needs the minimum sample before judging anyone', async () => {
    // 0% across only THREE marks — below threshold but insufficient history.
    const tables = markedStudent(
      {},
      [{ status: 'absent' }, { status: 'absent' }, { status: 'absent' }],
    )
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })
    expect(snapshot.students.lowAttendance).toBe(0)
    expect(
      snapshot.attention.some((i) => i.key === 'low_attendance'),
    ).toBe(false)
  })

  it('escalates never-paid old admissions to HIGH fee risk', async () => {
    const veryOldDate = new Date(
      NOW.getTime() - (FEE_ESCALATION_DAYS + 5) * 86_400_000,
    )
      .toISOString()
      .slice(0, 10)
    const recentDate = computePeriodWindow(NOW, 30).startKey // inside window
    const tables = baseTables()
    tables.admissions = [
      ok([
        // Old, NEVER paid -> high risk (escalates the issue).
        admissionRow({
          amount_paid: '0.00',
          payment_status: 'pending',
          admission_date: veryOldDate,
        }),
        // Same age but partially paid -> medium.
        admissionRow({
          id: ADM_2,
          amount_paid: '1000.00',
          payment_status: 'partial',
          admission_date: veryOldDate,
        }),
        // New admission with zero paid -> still medium.
        admissionRow({
          id: '33333333-3333-4333-8333-000000000003',
          amount_paid: '0.00',
          payment_status: 'pending',
          admission_date: recentDate,
        }),
      ]),
    ]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    expect(snapshot.fees.outstandingStudents).toHaveLength(3)
    const issue = snapshot.attention.find((i) => i.key === 'fee_outstanding')!
    expect(issue.severity).toBe('high') // escalated by highRiskFeeCount
    expect(issue.description).toContain(`over ${FEE_ESCALATION_DAYS} days`)
    expect(issue.href).toBe('/students')
  })

  it('counts enrolled students with zero marks while their batch held sessions', async () => {
    const tables = baseTables()
    tables.admissions = [
      ok([
        admissionRow(), // has a mark below
        admissionRow({ id: ADM_2, contact_name: 'Ghost Student' }), // none
        // Batchless students can't be tracked — excluded from the count.
        admissionRow({ id: '33333333-3333-4333-8333-000000000003', batch_id: null }),
      ]),
    ]
    tables.attendance_sessions = [ok([sessionRow()])]
    tables.attendance_records = [ok([recordRow()])]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    expect(snapshot.students.noActivity).toBe(1)
    const issue = snapshot.attention.find(
      (i) => i.key === 'no_attendance_activity',
    )
    expect(issue?.severity).toBe('medium')
    expect(issue?.href).toBe('/attendance')
  })

  it('orders the attention center high -> medium -> low deterministically', async () => {
    const tables = baseTables()
    tables.admissions = [
      ok([
        admissionRow({
          amount_paid: '0.00',
          payment_status: 'pending',
          admission_date: '2026-01-01',
        }),
      ]),
    ]
    tables.attendance_sessions = [
      ok([sessionRow(), sessionRow({ id: SESS_1 + '-x' })]),
    ]
    tables.attendance_records = [
      ok([
        recordRow({ status: 'absent' }),
        recordRow({ session_id: SESS_1 + '-x', status: 'absent' }),
      ]),
    ]
    tables.automation_follow_ups = [
      ok(null, 3),
      ok(null, 0),
      ok(null, 0),
      ok(null, 0),
      ok([]),
    ]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    expect(snapshot.attention.length).toBeGreaterThanOrEqual(2)
    const ranks = snapshot.attention.map((issue) =>
      issue.severity === 'high' ? 0 : issue.severity === 'medium' ? 1 : 2,
    )
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
  })
})

// ------------------------------------------------------------
// Range boundaries & clock injection
// ------------------------------------------------------------

describe('period windows', () => {
  it('computes inclusive UTC day keys ending today', () => {
    const window = computePeriodWindow(new Date('2026-08-26T18:30:00.000Z'), 7)
    expect(window.startKey).toBe('2026-08-20')
    expect(window.endKey).toBe('2026-08-26')
    expect(window.startIso).toBe('2026-08-20T00:00:00.000Z')
  })

  it('spans month boundaries without gaps', () => {
    const window = computePeriodWindow(new Date('2026-03-02T00:00:00.000Z'), 4)
    expect(window.startKey).toBe('2026-02-27')
  })
})

// ------------------------------------------------------------
// Activity feed composition
// ------------------------------------------------------------

describe('recent activity', () => {
  it('merges admissions, payments, exams and completed follow-ups newest-first', async () => {
    const tables = baseTables()
    tables.admissions = [
      ok([admissionRow({ created_at: '2026-08-19T05:00:00.000Z' })]),
    ]
    tables.payments = [
      ok([
        {
          id: 'p9',
          admission_id: ADM_1,
          amount: '2000.00',
          payment_date: '2026-08-24',
          payment_method: 'upi',
          created_at: '2026-08-24T09:00:00.000Z',
        },
      ]),
    ]
    tables.exam_events = [
      ok([
        {
          id: EXAM_1,
          name: 'Weekly Test 1',
          exam_date: '2026-08-23',
          status: 'completed',
          batch_id: null,
        },
      ]),
    ]
    tables.automation_follow_ups = [
      ok(null, 0),
      ok(null, 0),
      ok(null, 0),
      ok(null, 0),
      ok([
        {
          id: 'fu-9',
          title: 'Fee reminder handled',
          trigger_type: 'fee_outstanding',
          admission_id: ADM_1,
          completed_at: '2026-08-25T11:00:00.000Z',
        },
      ]),
    ]
    const db = makeDb(tables)
    const snapshot = await getInstituteOverview(db, ACCOUNT_ID, { now: NOW })

    expect(snapshot.activity.map((a) => a.kind)).toEqual([
      'followup',
      'payment',
      'exam',
      'admission',
    ])
    expect(snapshot.activity[0].href).toBe('/follow-up-queue')
    expect(snapshot.activity.length).toBeLessThanOrEqual(12)
  })
})








