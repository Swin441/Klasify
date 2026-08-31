// Phase 15 — Automated attendance & student engagement: service tests.
//
// Strategy: a chain-tolerant Supabase mock (every .eq/.in/.select chain
// shape resolves through per-table route handlers) + module mocks for
// the cross-phase boundaries (conversation resolution, WhatsApp send,
// Phase 10 smart follow-up triggers). The DB-unique idempotency
// boundaries themselves are emulated by route state (first-write-wins).

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { ScheduledClassRow } from '../schedule/types'
import {
  AttendanceAutomationNotFoundError,
  buildAttendanceRequestPayload,
  findClassForAccount,
  findSessionForAccount,
  finalizeAttendanceSession,
  isRequestDue,
  isResponseWindowOpen,
  prepareAttendanceForClass,
  processAttendanceReply,
  runAttendanceCronStep,
  sendAttendanceRequest,
} from './service'
import { resolveStudentConversation } from '../communications/service'
import { engineSendInteractive } from '../automations/meta-send'
import { evaluateAttendanceSaved } from '../smart-followups/triggers'

vi.mock('../communications/service', () => ({
  resolveStudentConversation: vi.fn(async () => 'conv-1'),
}))
vi.mock('../automations/meta-send', () => ({
  engineSendInteractive: vi.fn(async () => ({ whatsapp_message_id: 'wam-1' })),
}))
vi.mock('../smart-followups/triggers', () => ({
  evaluateAttendanceSaved: vi.fn(async () => undefined),
}))

const resolveMock = vi.mocked(resolveStudentConversation)
const sendMock = vi.mocked(engineSendInteractive)
const followUpMock = vi.mocked(evaluateAttendanceSaved)

beforeEach(() => {
  vi.clearAllMocks()
  // clearAllMocks keeps implementations set by earlier tests (e.g.
  // mockRejectedValue in failure tests), so every boundary mock is
  // explicitly restored to its default behaviour here.
  resolveMock.mockImplementation(async () => 'conv-1')
  sendMock.mockImplementation(async () => ({ whatsapp_message_id: 'wam-1' }))
  followUpMock.mockImplementation(async () => [])
})

// ---- chain-tolerant Supabase mock ------------------------------------------

interface RouteCtx {
  op: 'select' | 'insert' | 'upsert' | 'update' | 'delete'
  values: unknown
  filters: Array<[string, unknown]>
}
type RouteResult = {
  data?: unknown
  error?: { code?: string; message?: string } | null
}
type Route = (ctx: RouteCtx) => RouteResult | Promise<RouteResult>

/** Chain-tolerant Postgrest-builder stand-in (typed, no `any`). */
type Builder = {
  select: () => Builder
  eq: (key: string, value: unknown) => Builder
  in: (key: string, value: unknown) => Builder
  gte: () => Builder
  lte: () => Builder
  order: () => Builder
  limit: () => Builder
  range: () => Builder
  single: () => Promise<RouteResult>
  maybeSingle: () => Promise<RouteResult>
  insert: (values: unknown) => Builder
  upsert: (values: unknown) => Builder
  update: (values: unknown) => Builder
  delete: () => Builder
  then: (
    onFulfilled?: (result: RouteResult) => unknown,
    onRejected?: (error: unknown) => unknown,
  ) => Promise<unknown>
  catch: (onRejected?: (error: unknown) => unknown) => Promise<unknown>
}

function makeDb(routes: Record<string, Route> = {}) {
  const calls: Array<{
    table: string
    op: string
    values: unknown
    filters: Array<[string, unknown]>
  }> = []
  const build = (table: string, op: RouteCtx['op'], values: unknown): Builder => {
    const filters: Array<[string, unknown]> = []
    const run = (): Promise<RouteResult> => {
      calls.push({ table, op, values, filters: [...filters] })
      const route = routes[table]
      return Promise.resolve(route ? route({ op, values, filters }) : { data: null, error: null })
    }
    const b = {} as Builder
    b.select = () => b
    b.eq = (k: string, v: unknown) => {
      filters.push([k, v])
      return b
    }
    b.in = (k: string, v: unknown) => {
      filters.push([k, v])
      return b
    }
    b.gte = () => b
    b.lte = () => b
    b.order = () => b
    b.limit = () => b
    b.range = () => b
    b.single = run
    b.maybeSingle = run
    b.then = (onF?: (r: RouteResult) => unknown, onR?: (e: unknown) => unknown) =>
      run().then(onF, onR)
    b.catch = (onR?: (e: unknown) => unknown) => run().catch(onR)
    b.insert = (v: unknown) => build(table, 'insert', v)
    b.upsert = (v: unknown) => build(table, 'upsert', v)
    b.update = (v: unknown) => build(table, 'update', v)
    b.delete = () => build(table, 'delete', undefined)
    return b
  }
  const db = { from: (t: string) => build(t, 'select', undefined) } as unknown as SupabaseClient
  return { db, calls }
}

const ok = (data: unknown): RouteResult => ({ data, error: null })
const dbErr = (message: string, code?: string): RouteResult => ({
  data: null,
  error: { message, code },
})

// ---- fixtures ---------------------------------------------------------------

const A = '11111111-1111-1111-1111-111111111111'
const U = '22222222-2222-2222-2222-222222222222'
const B = '33333333-3333-3333-3333-333333333333'
const C = '44444444-4444-4444-4444-444444444444'
const S = '55555555-5555-5555-5555-555555555555'
const ADM = '66666666-6666-6666-6666-666666666666'
const CO = '77777777-7777-7777-7777-777777777777'

const pad = (n: number): string => String(n).padStart(2, '0')
const localDate = (d: Date): string =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const localTime = (d: Date): string => `${pad(d.getHours())}:${pad(d.getMinutes())}`

/** A class whose end time was ~1h ago: request due, window open. */
const PAST = pastEnd()
function pastEnd(): { class_date: string; end_time: string } {
  const d = new Date(Date.now() - 60 * 60_000)
  return { class_date: localDate(d), end_time: localTime(d) }
}

/** A class ending in ~30 minutes: request not yet due. */
function futureEnd(): { class_date: string; end_time: string } {
  const d = new Date(Date.now() + 30 * 60_000)
  return { class_date: localDate(d), end_time: localTime(d) }
}

const SESSION = {
  id: S,
  account_id: A,
  batch_id: B,
  attendance_date: PAST.class_date,
  status: 'active',
  finalized_at: null,
  finalized_by: null,
}

function makeClass(overrides: Partial<ScheduledClassRow> = {}): ScheduledClassRow {
  return {
    id: C,
    account_id: A,
    batch_id: B,
    class_date: PAST.class_date,
    start_time: '18:00',
    end_time: PAST.end_time,
    status: 'scheduled',
    title: 'Mathematics',
    subject: 'Mathematics',
    topic: null,
    instructor: null,
    location: null,
    notes: null,
    attendance_session_id: S,
    attendance_session: { status: 'active', finalized_at: null },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    batch: { id: B, name: 'Class 10', course_id: 'course-1', course: { name: 'Class 10' } },
    ...overrides,
  }
}

/** Account-aware base routes: a class from another account = nonexistent. */
function baseRoutes(): Record<string, Route> {
  return {
    scheduled_classes: ({ op, filters }) => {
      if (op !== 'select') return ok(null)
      const acct = filters.find(([k]) => k === 'account_id')?.[1]
      return ok(acct === A ? makeClass() : null)
    },
    attendance_sessions: ({ op }) =>
      op === 'select' ? ok(SESSION) : ok({ id: S }),
    admissions: () => ok({ id: ADM, status: 'admitted' }),
    attendance_records: ({ op }) => (op === 'upsert' ? ok([{ id: 'rec-1' }]) : ok([])),
    attendance_requests: ({ op }) => (op === 'select' ? ok(null) : ok({ id: 'req-1' })),
    batches: () => ok({ id: B }),
    whatsapp_config: () => ok({ user_id: U }),
  }
}

const replyInput = (replyId: string, overrides: Record<string, unknown> = {}) => ({
  accountId: A,
  userId: U,
  contactId: CO,
  replyId,
  ...overrides,
})

// ---- WhatsApp request payload ----------------------------------------------

describe('buildAttendanceRequestPayload', () => {
  it('renders the class context with the two response buttons', () => {
    const p = buildAttendanceRequestPayload(makeClass())
    if (p.kind !== 'buttons') throw new Error('expected a buttons payload')
    expect(p.body).toContain('Mathematics')
    expect(p.body).toContain('Class 10')
    expect(p.body).toContain("Did you attend today's class?")
    expect(p.buttons.map((b) => b.title)).toEqual(['Yes, I attended', 'I was absent'])
  })

  it('routes the tapped button back to the exact class', () => {
    const p = buildAttendanceRequestPayload(makeClass())
    if (p.kind !== 'buttons') throw new Error('expected a buttons payload')
    expect(p.buttons[0].id).toBe(`attendance_present:${C}`)
    expect(p.buttons[1].id).toBe(`attendance_absent:${C}`)
  })

  it('falls back to subject and course name for small institutes without titles', () => {
    const p = buildAttendanceRequestPayload(makeClass({ title: '', subject: '' }))
    expect(p.body).toContain('Class 10')
  })
})

// ---- timing helpers ----------------------------------------------------------

describe('timing helpers', () => {
  const DATE = '2026-06-15'
  const END = new Date(`${DATE}T19:00`)
  const at = (offsetMinutes: number): Date => new Date(END.getTime() + offsetMinutes * 60_000)

  it('isRequestDue only after class end + configured delay', () => {
    expect(isRequestDue({ class_date: DATE, end_time: '19:00' }, at(16))).toBe(true)
    expect(isRequestDue({ class_date: DATE, end_time: '19:00' }, at(10))).toBe(true)
    expect(isRequestDue({ class_date: DATE, end_time: '19:00' }, at(9))).toBe(false)
    expect(isRequestDue({ class_date: DATE, end_time: '19:00' }, at(-30))).toBe(false)
  })

  it('isRequestDue is false for an unparseable class time', () => {
    expect(isRequestDue({ class_date: 'not-a-date', end_time: 'x' }, new Date())).toBe(false)
  })

  it('isResponseWindowOpen stays open for 6 hours after the delay', () => {
    expect(isResponseWindowOpen({ class_date: DATE, end_time: '19:00' }, at(30))).toBe(true)
    expect(isResponseWindowOpen({ class_date: DATE, end_time: '19:00' }, at(359))).toBe(true)
    expect(isResponseWindowOpen({ class_date: DATE, end_time: '19:00' }, at(360))).toBe(true)
    expect(isResponseWindowOpen({ class_date: DATE, end_time: '19:00' }, at(370))).toBe(false)
    expect(isResponseWindowOpen({ class_date: DATE, end_time: '19:00' }, at(7 * 60))).toBe(false)
  })

  it('an unparseable window closes nothing (fail-open, stays pending)', () => {
    expect(isResponseWindowOpen({ class_date: 'nope', end_time: 'x' }, new Date())).toBe(true)
  })
})

// ---- account-scoped lookups ---------------------------------------------------

describe('account-scoped lookups', () => {
  it('findClassForAccount returns the class for its own account', async () => {
    const { db } = makeDb(baseRoutes())
    const cls = await findClassForAccount(db, A, C)
    expect(cls?.id).toBe(C)
    expect(cls?.batch?.name).toBe('Class 10')
  })

  it('findClassForAccount treats a foreign class as nonexistent', async () => {
    const { db, calls } = makeDb(baseRoutes())
    expect(await findClassForAccount(db, 'other-account', C)).toBeNull()
    expect(calls[0].filters).toEqual([
      ['account_id', 'other-account'],
      ['id', C],
    ])
  })

  it('findClassForAccount surfaces db errors as explicit failures', async () => {
    const { db } = makeDb({ scheduled_classes: () => dbErr('connection lost') })
    await expect(findClassForAccount(db, A, C)).rejects.toThrow(
      'Failed to load scheduled class',
    )
  })

  it('findSessionForAccount treats a foreign session as nonexistent', async () => {
    const { db } = makeDb({ attendance_sessions: () => ok(null) })
    expect(await findSessionForAccount(db, 'other-account', S)).toBeNull()
  })
})

// ---- session preparation ------------------------------------------------------

describe('prepareAttendanceForClass', () => {
  it('skips cancelled classes without any database writes', async () => {
    const { db, calls } = makeDb(baseRoutes())
    const r = await prepareAttendanceForClass(
      db,
      A,
      U,
      makeClass({ status: 'cancelled', attendance_session_id: null }),
    )
    expect(r).toEqual({ outcome: 'skipped_cancelled' })
    expect(calls).toHaveLength(0)
  })

  it('skips when the batch does not belong to the account', async () => {
    const { db, calls } = makeDb({ ...baseRoutes(), batches: () => ok(null) })
    const r = await prepareAttendanceForClass(
      db,
      A,
      U,
      makeClass({ attendance_session_id: null }),
    )
    expect(r).toEqual({ outcome: 'skipped_no_batch' })
    expect(calls.every((c) => !(c.table === 'attendance_sessions' && c.op === 'insert'))).toBe(
      true,
    )
  })

  it('returns already_linked when the class already owns a session', async () => {
    const { db, calls } = makeDb(baseRoutes())
    const r = await prepareAttendanceForClass(db, A, U, makeClass())
    expect(r).toEqual({ outcome: 'already_linked', sessionId: S })
    expect(calls.every((c) => c.op !== 'insert' && c.op !== 'update')).toBe(true)
  })

  it('reuses an existing manual session for the same batch+date', async () => {
    const { db, calls } = makeDb({
      ...baseRoutes(),
      attendance_sessions: ({ op }) =>
        op === 'select'
          ? ok({ ...SESSION })
          : ok({ id: S }),
    })
    const r = await prepareAttendanceForClass(
      db,
      A,
      U,
      makeClass({ attendance_session_id: null }),
    )
    expect(r).toEqual({ outcome: 'reused', sessionId: S })
    const link = calls.find((c) => c.op === 'update')
    expect(link?.table).toBe('scheduled_classes')
    expect(link?.values).toEqual({ attendance_session_id: S })
    expect(link?.filters).toEqual([
      ['account_id', A],
      ['id', C],
    ])
  })

  it('creates exactly one session and links it to the class', async () => {
    const { db, calls } = makeDb({
      ...baseRoutes(),
      attendance_sessions: ({ op }) => (op === 'select' ? ok(null) : ok({ id: S })),
    })
    const r = await prepareAttendanceForClass(
      db,
      A,
      U,
      makeClass({ attendance_session_id: null }),
    )
    expect(r).toEqual({ outcome: 'prepared', sessionId: S })
    const insert = calls.find((c) => c.op === 'insert')
    expect(insert?.table).toBe('attendance_sessions')
    expect(insert?.values).toMatchObject({ account_id: A, batch_id: B, created_by: U })
    const link = calls.find((c) => c.op === 'update')
    expect(link?.values).toEqual({ attendance_session_id: S })
  })

  it('reuses the winning session when a concurrent run already created it', async () => {
    let raced = false
    const { db } = makeDb({
      ...baseRoutes(),
      attendance_sessions: ({ op }) => {
        if (op === 'insert') {
          raced = true
          return dbErr('duplicate key value violates unique constraint', '23505')
        }
        return ok(raced ? { ...SESSION, id: 'winner-session' } : null)
      },
    })
    const r = await prepareAttendanceForClass(
      db,
      A,
      U,
      makeClass({ attendance_session_id: null }),
    )
    expect(r).toEqual({ outcome: 'reused', sessionId: 'winner-session' })
  })

  it('repeated preparation never creates a second session', async () => {
    let inserts = 0
    const { db } = makeDb({
      ...baseRoutes(),
      attendance_sessions: ({ op }) => {
        if (op === 'insert') {
          inserts += 1
          return ok({ id: S })
        }
        return ok(null)
      },
    })
    const first = await prepareAttendanceForClass(
      db,
      A,
      U,
      makeClass({ attendance_session_id: null }),
    )
    expect(first).toEqual({ outcome: 'prepared', sessionId: S })
    // The cron reloads the class (now linked) and runs preparation again.
    const second = await prepareAttendanceForClass(db, A, U, makeClass())
    expect(second).toEqual({ outcome: 'already_linked', sessionId: S })
    expect(inserts).toBe(1)
  })
})

// ---- WhatsApp attendance request ----------------------------------------------

describe('sendAttendanceRequest', () => {
  const admission = { id: ADM, contact_id: CO }

  it('does nothing when the class has no prepared session', async () => {
    const { db, calls } = makeDb(baseRoutes())
    const r = await sendAttendanceRequest(
      db,
      A,
      U,
      makeClass({ attendance_session_id: null }),
      admission,
    )
    expect(r).toEqual({ outcome: 'not_in_window', admissionId: ADM })
    expect(calls).toHaveLength(0)
  })

  it('does not send before the request delay has elapsed', async () => {
    const { db, calls } = makeDb(baseRoutes())
    const r = await sendAttendanceRequest(
      db,
      A,
      U,
      makeClass(futureEnd()),
      admission,
    )
    expect(r.outcome).toBe('not_in_window')
    expect(calls).toHaveLength(0)
  })

  it('never sends for a cancelled class', async () => {
    const { db } = makeDb(baseRoutes())
    const r = await sendAttendanceRequest(
      db,
      A,
      U,
      makeClass({ status: 'cancelled' }),
      admission,
    )
    expect(r.outcome).toBe('not_in_window')
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('never sends a second request for the same class+student', async () => {
    const { db, calls } = makeDb({
      ...baseRoutes(),
      attendance_requests: ({ op }) =>
        op === 'select' ? ok({ id: 'req-1', status: 'sent' }) : ok([{ id: 'req-1' }]),
    })
    const r = await sendAttendanceRequest(db, A, U, makeClass(), admission)
    expect(r).toEqual({ outcome: 'already_sent', admissionId: ADM, requestId: 'req-1' })
    expect(sendMock).not.toHaveBeenCalled()
    expect(calls.every((c) => c.op !== 'upsert')).toBe(true)
  })

  it('retries once after a failed attempt', async () => {
    const { db, calls } = makeDb({
      ...baseRoutes(),
      attendance_requests: ({ op }) =>
        op === 'select' ? ok({ id: 'req-1', status: 'failed' }) : ok([{ id: 'req-1' }]),
    })
    const r = await sendAttendanceRequest(db, A, U, makeClass(), admission)
    expect(r.outcome).toBe('request_sent')
    expect(sendMock).toHaveBeenCalledTimes(1)
    const up = calls.find((c) => c.op === 'upsert')
    expect((up?.values as Record<string, unknown>).status).toBe('sent')
  })

  it('records an explicit failure when the student has no contact', async () => {
    const { db, calls } = makeDb(baseRoutes())
    const r = await sendAttendanceRequest(db, A, U, makeClass(), {
      id: ADM,
      contact_id: null,
    })
    expect(r).toEqual({ outcome: 'no_contact', admissionId: ADM })
    const up = calls.find((c) => c.op === 'upsert')
    expect((up?.values as Record<string, unknown>).status).toBe('failed')
  })

  it('records an explicit failure when no conversation can be resolved', async () => {
    resolveMock.mockRejectedValueOnce(new Error('no whatsapp config'))
    const { db, calls } = makeDb(baseRoutes())
    const r = await sendAttendanceRequest(db, A, U, makeClass(), admission)
    expect(r.outcome).toBe('no_contact')
    const up = calls.find((c) => c.op === 'upsert')
    expect((up?.values as Record<string, unknown>).status).toBe('failed')
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('sends through the shared WhatsApp abstraction exactly once', async () => {
    const { db, calls } = makeDb(baseRoutes())
    const r = await sendAttendanceRequest(db, A, U, makeClass(), admission)
    expect(r).toEqual({
      outcome: 'request_sent',
      admissionId: ADM,
      requestId: 'req-1',
    })
    expect(sendMock).toHaveBeenCalledTimes(1)
    expect(sendMock.mock.calls[0][0]).toMatchObject({
      accountId: A,
      conversationId: 'conv-1',
      contactId: CO,
    })
    const up = calls.find((c) => c.op === 'upsert')
    expect(up?.values).toMatchObject({
      account_id: A,
      scheduled_class_id: C,
      admission_id: ADM,
      conversation_id: 'conv-1',
      message_id: 'wam-1',
      status: 'sent',
    })
  })

  it('a WhatsApp failure never marks the student absent', async () => {
    sendMock.mockRejectedValueOnce(new Error('meta 500'))
    const { db, calls } = makeDb(baseRoutes())
    const r = await sendAttendanceRequest(db, A, U, makeClass(), admission)
    expect(r.outcome).toBe('request_failed')
    expect(calls.every((c) => c.table !== 'attendance_records')).toBe(true)
    const up = calls.find((c) => c.op === 'upsert')
    expect((up?.values as Record<string, unknown>).status).toBe('failed')
  })
})

// ---- WhatsApp attendance request (part 2 of 2) --------------------------------

describe('sendAttendanceRequest — request window boundary', () => {
  const admission = { id: ADM, contact_id: CO }

  it('sends only within the response window', async () => {
    const d = new Date(Date.now() - 7 * 60 * 60_000)
    const cls = makeClass({ class_date: localDate(d), end_time: localTime(d) })
    const { db, calls } = makeDb(baseRoutes())
    const r = await sendAttendanceRequest(db, A, U, cls, admission)
    expect(r.outcome).toBe('not_in_window')
    expect(calls).toHaveLength(0)
  })
})

// ---- student response (inbound WhatsApp) — part 1 of 2 ------------------------

describe('processAttendanceReply — access control', () => {
  it('ignores ambiguous replies and keeps students pending', async () => {
    const { db, calls } = makeDb(baseRoutes())
    for (const text of [
      'maybe',
      'yes tomorrow',
      'I was late',
      'which class?',
      'not sure',
      'present',
    ]) {
      const r = await processAttendanceReply(db, replyInput(text))
      expect(r.outcome).toBe('unrecognized')
    }
    expect(calls).toHaveLength(0)
    expect(followUpMock).not.toHaveBeenCalled()
  })

  it('rejects malformed or forged class ids', async () => {
    const { db, calls } = makeDb(baseRoutes())
    expect(
      (await processAttendanceReply(db, replyInput('attendance_present:not-a-uuid')))
        .outcome,
    ).toBe('invalid_class_id')
    expect(
      (await processAttendanceReply(db, replyInput('attendance_absent:undefined')))
        .outcome,
    ).toBe('invalid_class_id')
    expect(calls).toHaveLength(0)
  })

  it('treats a foreign class as nonexistent', async () => {
    const { db } = makeDb({ ...baseRoutes(), scheduled_classes: () => ok(null) })
    const r = await processAttendanceReply(db, replyInput(`attendance_present:${C}`))
    expect(r.outcome).toBe('class_not_found')
  })

  it('never records attendance for a cancelled class', async () => {
    const { db, calls } = makeDb({
      ...baseRoutes(),
      scheduled_classes: ({ op, filters }) => {
        if (op !== 'select') return ok(null)
        const acct = filters.find(([k]) => k === 'account_id')?.[1]
        return ok(acct === A ? makeClass({ status: 'cancelled' }) : null)
      },
    })
    const r = await processAttendanceReply(db, replyInput(`attendance_present:${C}`))
    expect(r.outcome).toBe('cancelled_class')
    expect(calls.every((c) => c.table !== 'attendance_records')).toBe(true)
    expect(followUpMock).not.toHaveBeenCalled()
  })

  it('stays pending when the class has no prepared session', async () => {
    const { db } = makeDb({
      ...baseRoutes(),
      scheduled_classes: ({ op, filters }) => {
        if (op !== 'select') return ok(null)
        const acct = filters.find(([k]) => k === 'account_id')?.[1]
        return ok(acct === A ? makeClass({ attendance_session_id: null }) : null)
      },
    })
    const r = await processAttendanceReply(db, replyInput(`attendance_present:${C}`))
    expect(r.outcome).toBe('no_session')
  })

  it('rejects replies after finalization', async () => {
    const { db } = makeDb({
      ...baseRoutes(),
      attendance_sessions: ({ op }) =>
        op === 'select' ? ok({ ...SESSION, status: 'finalized' }) : ok(null),
    })
    const r = await processAttendanceReply(db, replyInput(`attendance_present:${C}`))
    expect(r.outcome).toBe('finalized')
  })

  it('rejects replies after the response window closes', async () => {
    const d = new Date(Date.now() - 8 * 60 * 60_000)
    const cls = makeClass({ class_date: localDate(d), end_time: localTime(d) })
    const { db } = makeDb({
      ...baseRoutes(),
      scheduled_classes: ({ op, filters }) => {
        if (op !== 'select') return ok(null)
        const acct = filters.find(([k]) => k === 'account_id')?.[1]
        return ok(acct === A ? cls : null)
      },
    })
    const r = await processAttendanceReply(db, replyInput(`attendance_present:${C}`))
    expect(r.outcome).toBe('window_closed')
  })

  it('only a student of the class batch can respond', async () => {
    const { db, calls } = makeDb({ ...baseRoutes(), admissions: () => ok(null) })
    const r = await processAttendanceReply(db, replyInput(`attendance_present:${C}`))
    expect(r.outcome).toBe('not_in_batch')
    const adm = calls.find((c) => c.table === 'admissions')
    expect(adm?.filters).toEqual([
      ['account_id', A],
      ['contact_id', CO],
      ['batch_id', B],
    ])
  })
})

// ---- student response (inbound WhatsApp) — part 2 of 2 ------------------------

describe('processAttendanceReply — recording', () => {
  it('records a Present reply with a whatsapp source', async () => {
    const { db, calls } = makeDb(baseRoutes())
    const r = await processAttendanceReply(db, replyInput(`attendance_present:${C}`))
    expect(r).toEqual({
      outcome: 'recorded',
      status: 'present',
      admissionId: ADM,
      sessionId: S,
    })
    const up = calls.find((c) => c.table === 'attendance_records' && c.op === 'upsert')
    expect(up?.values).toMatchObject({
      account_id: A,
      session_id: S,
      admission_id: ADM,
      status: 'present',
      source: 'whatsapp',
    })
    expect(followUpMock).toHaveBeenCalledTimes(1)
  })

  it('records an Absent reply and hands the authoritative absence to smart follow-ups', async () => {
    const { db } = makeDb(baseRoutes())
    const r = await processAttendanceReply(db, replyInput(`attendance_absent:${C}`))
    expect(r).toEqual({
      outcome: 'recorded',
      status: 'absent',
      admissionId: ADM,
      sessionId: S,
    })
    expect(followUpMock).toHaveBeenCalledWith(expect.anything(), A, U, {
      sessionId: S,
      date: PAST.class_date,
      records: [{ admission_id: ADM, status: 'absent' }],
    })
  })

  it('a repeated webhook never creates a second record or a second follow-up', async () => {
    let stored = false
    const { db } = makeDb({
      ...baseRoutes(),
      attendance_records: ({ op }) => {
        if (op !== 'upsert') return ok([])
        if (stored) return ok([])
        stored = true
        return ok([{ id: 'rec-1' }])
      },
    })
    const first = await processAttendanceReply(db, replyInput(`attendance_present:${C}`))
    const second = await processAttendanceReply(db, replyInput(`attendance_present:${C}`))
    expect(first.outcome).toBe('recorded')
    expect(second.outcome).toBe('recorded')
    expect(followUpMock).toHaveBeenCalledTimes(1)
  })

  it('cross-account access can never record attendance', async () => {
    const { db, calls } = makeDb(baseRoutes())
    const r = await processAttendanceReply(
      db,
      replyInput(`attendance_present:${C}`, { accountId: 'attacker-account' }),
    )
    expect(r.outcome).toBe('class_not_found')
    expect(calls[0].filters[0]).toEqual(['account_id', 'attacker-account'])
    expect(calls.every((c) => c.table !== 'attendance_records')).toBe(true)
  })

  it('an unexpected db failure during recording is explicit, not silent', async () => {
    const { db } = makeDb({
      ...baseRoutes(),
      attendance_records: ({ op }) =>
        op === 'upsert' ? dbErr('write failed') : ok([]),
    })
    await expect(
      processAttendanceReply(db, replyInput(`attendance_present:${C}`)),
    ).rejects.toThrow('Failed to record attendance')
  })
})

// ---- finalization (staff review) — part 1 of 2 ---------------------------------

describe('finalizeAttendanceSession — session level', () => {
  it('throws for a foreign session', async () => {
    const { db } = makeDb({ attendance_sessions: () => ok(null) })
    await expect(finalizeAttendanceSession(db, A, U, S)).rejects.toThrow(
      AttendanceAutomationNotFoundError,
    )
  })

  it('is idempotent once finalized', async () => {
    const { db, calls } = makeDb({
      attendance_sessions: ({ op }) =>
        op === 'select' ? ok({ ...SESSION, status: 'finalized' }) : ok(null),
    })
    const r = await finalizeAttendanceSession(db, A, U, S)
    expect(r).toEqual({ outcome: 'already_finalized', sessionId: S, addedRecords: 0 })
    expect(calls.every((c) => c.op !== 'update' && c.op !== 'upsert')).toBe(true)
  })

  it('finalizes the session with the staff identity', async () => {
    const { db, calls } = makeDb({
      attendance_sessions: ({ op }) => (op === 'select' ? ok(SESSION) : ok(null)),
    })
    const r = await finalizeAttendanceSession(db, A, U, S)
    expect(r).toEqual({ outcome: 'finalized', sessionId: S, addedRecords: 0 })
    const up = calls.find((c) => c.op === 'update')
    expect(up?.table).toBe('attendance_sessions')
    expect(up?.values).toMatchObject({ status: 'finalized', finalized_by: U })
    expect(up?.filters).toEqual([
      ['account_id', A],
      ['id', S],
      ['status', 'active'],
    ])
  })
})

// ---- finalization (staff review) — part 2 of 2: bulk confirm --------------------

describe('finalizeAttendanceSession — bulk confirm pending', () => {
  it('bulk-confirms only pending students as present', async () => {
    const { db, calls } = makeDb({
      attendance_sessions: ({ op }) => (op === 'select' ? ok(SESSION) : ok(null)),
      admissions: () =>
        ok([
          { id: 'adm-1', contact_id: null },
          { id: 'adm-2', contact_id: null },
          { id: 'adm-3', contact_id: null },
        ]),
      attendance_records: ({ op }) =>
        op === 'select' ? ok([{ admission_id: 'adm-3' }]) : ok([{ id: 'r1' }, { id: 'r2' }]),
    })
    const r = await finalizeAttendanceSession(db, A, U, S, { fillPendingPresent: true })
    expect(r).toEqual({ outcome: 'finalized', sessionId: S, addedRecords: 2 })
    const up = calls.find((c) => c.table === 'attendance_records' && c.op === 'upsert')
    expect(up?.values).toEqual([
      { account_id: A, session_id: S, admission_id: 'adm-1', status: 'present', source: 'staff' },
      { account_id: A, session_id: S, admission_id: 'adm-2', status: 'present', source: 'staff' },
    ])
    expect(followUpMock).toHaveBeenCalledTimes(1)
  })

  it('adds nothing when every roster student already has a record', async () => {
    const { db, calls } = makeDb({
      attendance_sessions: ({ op }) => (op === 'select' ? ok(SESSION) : ok(null)),
      admissions: () => ok([{ id: 'adm-1', contact_id: null }]),
      attendance_records: ({ op }) =>
        op === 'select' ? ok([{ admission_id: 'adm-1' }]) : ok([]),
    })
    const r = await finalizeAttendanceSession(db, A, U, S, { fillPendingPresent: true })
    expect(r).toEqual({ outcome: 'finalized', sessionId: S, addedRecords: 0 })
    expect(calls.every((c) => !(c.table === 'attendance_records' && c.op === 'upsert'))).toBe(
      true,
    )
    expect(followUpMock).not.toHaveBeenCalled()
  })
})

// ---- cron step ------------------------------------------------------------------

describe('runAttendanceCronStep', () => {
  it('does nothing with no candidate classes', async () => {
    const { db, calls } = makeDb({ scheduled_classes: () => ok([]) })
    const r = await runAttendanceCronStep(db)
    expect(r).toEqual({
      prepared: 0,
      skipped: 0,
      requested: 0,
      alreadySent: 0,
      sendFailures: 0,
      classesProcessed: 0,
    })
    expect(calls.every((c) => c.table === 'scheduled_classes')).toBe(true)
  })

  it('skips cancelled classes defensively', async () => {
    const { db } = makeDb({
      scheduled_classes: () => ok([makeClass({ status: 'cancelled' })]),
    })
    const r = await runAttendanceCronStep(db)
    expect(r.skipped).toBe(1)
    expect(r.classesProcessed).toBe(0)
  })

  it('prepares the session and requests attendance for a due class', async () => {
    let prepared = false
    const { db } = makeDb({
      ...baseRoutes(),
      scheduled_classes: ({ op, filters }) => {
        if (op === 'update') {
          prepared = true
          return ok(null)
        }
        const cls = makeClass({ attendance_session_id: prepared ? S : null })
        return filters.some(([k]) => k === 'id') ? ok(cls) : ok([cls])
      },
      attendance_sessions: ({ op }) => (op === 'insert' ? ok({ id: S }) : ok(null)),
      admissions: () => ok([{ id: ADM, contact_id: CO }]),
    })
    const r = await runAttendanceCronStep(db)
    expect(r).toMatchObject({ prepared: 1, requested: 1, classesProcessed: 1 })
    expect(sendMock).toHaveBeenCalledTimes(1)
  })

  it('counts already-delivered requests without resending', async () => {
    const { db } = makeDb({
      scheduled_classes: () => ok([makeClass()]),
      admissions: () => ok([{ id: ADM, contact_id: CO }]),
      attendance_requests: ({ op }) =>
        op === 'select' ? ok({ id: 'req-9', status: 'sent' }) : ok([{ id: 'req-9' }]),
    })
    const r = await runAttendanceCronStep(db)
    expect(r).toMatchObject({ requested: 0, alreadySent: 1, classesProcessed: 1 })
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('counts send failures but never fabricates absences', async () => {
    sendMock.mockRejectedValue(new Error('meta down'))
    const { db, calls } = makeDb({
      ...baseRoutes(),
      scheduled_classes: () => ok([makeClass()]),
      admissions: () => ok([{ id: ADM, contact_id: CO }]),
    })
    const r = await runAttendanceCronStep(db)
    expect(r).toMatchObject({ sendFailures: 1, requested: 0 })
    expect(calls.every((c) => c.table !== 'attendance_records')).toBe(true)
  })

  it('does not send when the response window has closed', async () => {
    const d = new Date(Date.now() - 8 * 60 * 60_000)
    const cls = makeClass({ class_date: localDate(d), end_time: localTime(d) })
    const { db } = makeDb({
      scheduled_classes: () => ok([cls]),
      admissions: () => ok([{ id: ADM, contact_id: CO }]),
    })
    const r = await runAttendanceCronStep(db)
    expect(r.classesProcessed).toBe(0)
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('re-running the cron never double-sends or double-prepares', async () => {
    let prepared = false
    let sent = false
    const { db } = makeDb({
      ...baseRoutes(),
      scheduled_classes: ({ op, filters }) => {
        if (op === 'update') {
          prepared = true
          return ok(null)
        }
        const cls = makeClass({ attendance_session_id: prepared ? S : null })
        return filters.some(([k]) => k === 'id') ? ok(cls) : ok([cls])
      },
      attendance_sessions: ({ op }) => (op === 'insert' ? ok({ id: S }) : ok(null)),
      admissions: () => ok([{ id: ADM, contact_id: CO }]),
      attendance_requests: ({ op }) => {
        if (op === 'select') return ok(sent ? { id: 'req-1', status: 'sent' } : null)
        sent = true
        return ok({ id: 'req-1' })
      },
    })
    const r1 = await runAttendanceCronStep(db)
    expect(r1).toMatchObject({ prepared: 1, requested: 1 })
    const r2 = await runAttendanceCronStep(db)
    expect(r2).toMatchObject({ prepared: 0, requested: 0, alreadySent: 1 })
    expect(sendMock).toHaveBeenCalledTimes(1)
  })
})
