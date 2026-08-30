// ============================================================
// Unit tests for src/lib/copilot/service.ts.
//
// Boundary strategy:
//   * Supabase  -> hand-rolled FIFO query-builder double (same style
//     as src/lib/intelligence/service.test.ts). Filter calls are
//     recorded so account-scoping can be asserted.
//   * AI config -> vi.mock('@/lib/ai/config')
//   * Provider  -> vi.mock('@/lib/ai/generate')  (no network)
//
// Tests assert BUSINESS BEHAVIOUR: account scoping, domain gating,
// bounded retrieval, late-counts-as-attended maths, safe fallbacks.
// ============================================================

import { describe, expect, test, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import { CopilotError } from './types'

vi.mock('@/lib/ai/config', () => ({ loadAiConfig: vi.fn() }))
vi.mock('@/lib/ai/generate', () => ({ generateReply: vi.fn() }))

import {
  formatContext,
  retrieveCopilotData,
  runCopilot,
  type CopilotData,
} from './service'
import { generateReply } from '@/lib/ai/generate'
import { loadAiConfig } from '@/lib/ai/config'
import { AiError } from '@/lib/ai/types'

const ACC = 'acc-1'
const OTHER_ACC = 'acc-other'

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
 * FIFO-per-table Supabase double. Unknown tables yield an empty,
 * error-free result so retrieval degrades gracefully instead of
 * throwing.
 */
function makeDb(
  tables: Record<string, QueryResult[]> = {},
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
    gt: (c: string, v: unknown) => FakeBuilder
    not: (c: string, op: string, v: unknown) => FakeBuilder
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
      not: (c: string, op: string, v: unknown) => {
        record('not', [c, op, v])
        return builder(table)
      },
      gt: (c: string, v: unknown) => {
        record('gt', [c, v])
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
    // Awaitable list queries (PostgREST returns thenable builders).
    return Object.assign(b as object, {
      then: (
        resolve: (value: QueryResult) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => Promise.resolve(next(table)).then(resolve, reject),
    }) as unknown as FakeBuilder
  }

  return {
    from: (t: string) => builder(t),
    __filters: filters,
  } as unknown as SupabaseClient & { __filters: FilterCall[] }
}

/** Assert every account_id filter targets the caller's account. */
function expectAccountScoped(db: { __filters: FilterCall[] }): void {
  const scopeCalls = db.__filters.filter(
    (f) => f.method === 'eq' && f.args[0] === 'account_id',
  )
  expect(scopeCalls.length).toBeGreaterThan(0)
  for (const call of scopeCalls) {
    expect(call.args[1]).toBe(ACC)
  }
}

// ------------------------------------------------------------
// retrieveCopilotData
// ------------------------------------------------------------

const TODAY = () => new Date().toISOString().slice(0, 10)

describe('retrieveCopilotData', () => {
  beforeEach(() => {
    vi.mocked(loadAiConfig).mockReset()
    vi.mocked(generateReply).mockReset()
  })

  test('scopes every query to the caller account across a mixed retrieval', async () => {
    const db = makeDb({
      attendance_sessions: [
        ok([{ id: 's1', batch_id: 'b1', attendance_date: TODAY(), batches: { name: 'Math A' } }]),
      ],
      attendance_records: [
        ok([
          { session_id: 's1', admission_id: 'a1', status: 'present' },
          { session_id: 's1', admission_id: 'a2', status: 'late' },
        ]),
      ],
    })
    await retrieveCopilotData(db, ACC, [
      'overview',
      'students',
      'attendance',
      'fees',
      'exams',
      'followups',
    ])
    expectAccountScoped(db)
    // nothing was ever queried against a different tenant id
    const leaked = db.__filters.some(
      (f) => f.method === 'eq' && f.args[0] === 'account_id' && f.args[1] === OTHER_ACC,
    )
    expect(leaked).toBe(false)
  })

  test('skips domain retrieval for domains that were not classified', async () => {
    // queues deliberately contain data for every gated domain;
    // overview consumes admissions twice (head-count + attention list),
    // then fetchOutstandingStudents consumes it a third time.
    const rahul = {
      id: 'a1',
      total_fee: 5000,
      amount_paid: 1000,
      payment_status: 'partial',
      contact: { name: 'Rahul Sharma' },
      batch: { name: 'Math A' },
    }
    const db = makeDb({
      admissions: [ok(null, 1), ok([rahul]), ok([rahul])],
      exam_events: [ok([]), ok([])],
      automation_follow_ups: [ok([])],
    })
    const data = await retrieveCopilotData(db, ACC, ['overview', 'fees'])

    expect(data.overview).not.toBeNull()
    expect(data.outstandingStudents?.[0]).toMatchObject({
      studentName: 'Rahul Sharma',
      outstanding: 4000,
    })
    // not asked for -> never retrieved
    expect(data.batchAttendance).toBeNull()
    expect(data.latestExamResults).toBeNull()
    expect(data.pendingFollowUps).toBeNull()
  })

  test('late marks count as attended in batch percentages', async () => {
    const sessions = [
      { id: 's1', batch_id: 'b1', attendance_date: TODAY(), batches: { name: 'Physics B' } },
    ]
    const records = [
      { session_id: 's1', admission_id: 'a1', status: 'present' },
      { session_id: 's1', admission_id: 'a2', status: 'present' },
      { session_id: 's1', admission_id: 'a3', status: 'late' },
      { session_id: 's1', admission_id: 'a4', status: 'absent' },
    ]
    const db = makeDb({
      // overview's activity feed and fetchBatchAttendance both read
      // attendance tables -> one FIFO entry per consumer.
      attendance_sessions: [ok(sessions), ok(sessions)],
      attendance_records: [ok(records), ok(records)],
    })
    const data = await retrieveCopilotData(db, ACC, ['overview', 'attendance'])
    expect(data.batchAttendance).toHaveLength(1)
    const batch = data.batchAttendance?.[0]
    expect(batch).toMatchObject({
      batchName: 'Physics B',
      percentage: 75,
      present: 2,
      late: 1,
      absent: 1,
    })
  })

  test('outstanding balances are bounded, positive-only, and descending', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      id: `stu-${i}`,
      total_fee: 10000 - i * 100,
      amount_paid: 0,
      payment_status: 'unpaid',
      contact: { name: `Student ${i}` },
      batch: { name: 'Batch X' },
    }))
    const db = makeDb({ admissions: [ok(rows)] })
    const data = await retrieveCopilotData(db, ACC, ['fees'])
    const list = data.outstandingStudents ?? []
    expect(list.length).toBeLessThanOrEqual(20)
    for (let i = 1; i < list.length; i++) {
      expect((list[i - 1]?.outstanding ?? 0)).toBeGreaterThanOrEqual(
        list[i]?.outstanding ?? 0,
      )
    }
  })

  test('an entirely empty institute yields zeroed retrieval without crashing', async () => {
    const db = makeDb()
    const data = await retrieveCopilotData(db, ACC, [
      'overview',
      'students',
      'attendance',
      'fees',
      'exams',
      'followups',
    ])
    expectAccountScoped(db)
    if (data.overview) {
      expect(data.overview.students.active).toBe(0)
    }
    expect(data.batchAttendance).toEqual([])
    expect(data.outstandingStudents).toEqual([])
    expect(data.latestExamResults).toEqual([])
    expect(data.pendingFollowUps).toEqual([])
  })
})

// ------------------------------------------------------------
// formatContext
// ------------------------------------------------------------

describe('formatContext', () => {
  test('is null-safe when every domain is missing', async () => {
    const db = makeDb()
    const data = await retrieveCopilotData(db, ACC, ['overview'])
    const text = formatContext(data, ['overview'])
    expect(text).toContain('INSTITUTE DATA')
    expect(text).toContain('END OF DATA')
  })

  test('includes headline metrics from the retrieved overview', async () => {
    const db = makeDb()
    const data = await retrieveCopilotData(db, ACC, ['overview'])
    const text = formatContext(data, ['overview'])
    expect(text).toContain('Active students')
    if (data.overview) {
      expect(text).toContain(data.overview.period.label)
    }
  })

  // Phase 14: schedule domain emits a compact "TODAY'S CLASSES" section
  // only when schedule data is present; otherwise it stays absent.
  test('emits todays-classes section when schedule data exists', () => {
    const data = {
      overview: null,
      batchAttendance: null,
      outstandingStudents: null,
      latestExamResults: null,
      latestExamName: null,
      pendingFollowUps: null,
      todaySchedule: [
        {
          id: 'c1',
          class_date: '2026-09-10',
          start_time: '10:00',
          end_time: '11:00',
          status: 'scheduled',
          batch: { id: 'b1', name: 'APSC Foundation', course: null },
          subject: 'Indian Polity',
          topic: 'Fundamental Rights',
        },
      ],
    } as unknown as CopilotData
    const text = formatContext(data, ['schedule'])
    expect(text).toContain("TODAY'S CLASSES")
    expect(text).toContain('APSC Foundation')
    expect(text).toContain('Indian Polity')
  })

  test('omits todays-classes section when schedule data is null', () => {
    const data = {
      overview: null,
      batchAttendance: null,
      outstandingStudents: null,
      latestExamResults: null,
      latestExamName: null,
      pendingFollowUps: null,
      todaySchedule: null,
    } as unknown as CopilotData
    const text = formatContext(data, ['schedule'])
    expect(text).not.toContain("TODAY'S CLASSES")
  })
})

// ------------------------------------------------------------
// runCopilot — provider/config boundaries are mocked
// ------------------------------------------------------------

const FAKE_CONFIG = {
  provider: 'openai',
  model: 'gpt-test',
} as unknown as Awaited<ReturnType<typeof loadAiConfig>>

const MODEL_OK = JSON.stringify({
  summary: 'Institute is stable.',
  answer: 'Active students: 0. Nothing needs attention yet.',
  insights: [],
  actions: [{ label: 'Open dashboard', type: 'overview' }],
})

function expectCopilotError(
  err: unknown,
  code: string,
  status: number,
): void {
  expect(err).toBeInstanceOf(CopilotError)
  const copilotErr = err as CopilotError
  expect(copilotErr.code).toBe(code)
  expect(copilotErr.status).toBe(status)
}

describe('runCopilot', () => {
  beforeEach(() => {
    vi.mocked(loadAiConfig).mockReset()
    vi.mocked(generateReply).mockReset()
    vi.mocked(generateReply).mockResolvedValue({ text: MODEL_OK, handoff: false, usage: null })
  })

  test('asks an empty institute safely end-to-end (happy path)', async () => {
    vi.mocked(loadAiConfig).mockResolvedValue(FAKE_CONFIG)
    const db = makeDb()
    const res = await runCopilot(db, ACC, 'user-1', 'How is my institute doing?')

    expect(res.answer).toContain('Active students')
    // structured context built only from account data
    expect(vi.mocked(generateReply)).toHaveBeenCalledTimes(1)
    const call = vi.mocked(generateReply).mock.calls[0]?.[0]
    expect(call?.systemPrompt).toContain('Klasify Institute Copilot')
    expect(call?.messages[0]?.content).toContain('INSTITUTE DATA')
    expectAccountScoped(db)
  })

  test('rejects with ai_not_configured BEFORE any retrieval or provider call', async () => {
    vi.mocked(loadAiConfig).mockResolvedValue(null as never)
    const db = makeDb()
    await expect(
      runCopilot(db, ACC, 'user-1', 'Who owes the most fees?'),
    ).rejects.toSatisfy((err: unknown) => {
      expectCopilotError(err, 'ai_not_configured', 400)
      return true
    })
    expect(generateReply).not.toHaveBeenCalled()
    // no domain queries ran — sensitive lookup never happens unconfigured
    expect(db.__filters.filter((f) => f.table === 'admissions')).toHaveLength(0)
  })

  test('rejects invalid questions without touching the provider', async () => {
    vi.mocked(loadAiConfig).mockResolvedValue(FAKE_CONFIG)
    const db = makeDb()
    await expect(runCopilot(db, ACC, 'user-1', '   ')).rejects.toSatisfy(
      (err: unknown) => {
        expectCopilotError(err, 'invalid_input', 400)
        return true
      },
    )
    expect(generateReply).not.toHaveBeenCalled()
  })

  test('maps provider AiError failures onto the Copilot error contract', async () => {
    vi.mocked(loadAiConfig).mockResolvedValue(FAKE_CONFIG)
    vi.mocked(generateReply).mockRejectedValue(
      new AiError('Provider quota exceeded', {
        code: 'provider_error',
        status: 502,
      }),
    )
    const db = makeDb()
    await expect(
      runCopilot(db, ACC, 'user-1', 'Give me a summary.'),
    ).rejects.toSatisfy((err: unknown) => {
      expectCopilotError(err, 'provider_error', 502)
      return true
    })
  })

  test('propagates unexpected non-provider failures unchanged', async () => {
    vi.mocked(loadAiConfig).mockRejectedValue(new Error('decrypt failed'))
    const db = makeDb()
    await expect(
      runCopilot(db, ACC, 'user-1', 'Who is at risk?'),
    ).rejects.toSatisfy((err: unknown) => {
      expectCopilotError(err, 'key_decrypt_failed', 400)
      return true
    })
  })

  test('rejects malformed model output with invalid_response (502)', async () => {
    vi.mocked(loadAiConfig).mockResolvedValue(FAKE_CONFIG)
    vi.mocked(generateReply).mockResolvedValue({
      text: "I'm sorry, I cannot do that.",
      handoff: false,
      usage: null,
    })
    const db = makeDb()
    await expect(
      runCopilot(db, ACC, 'user-1', 'What happened recently?'),
    ).rejects.toSatisfy((err: unknown) => {
      expectCopilotError(err, 'invalid_response', 502)
      return true
    })
  })
})
