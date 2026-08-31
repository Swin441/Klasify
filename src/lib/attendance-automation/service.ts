// ============================================================
// Attendance automation service - Phase 15.
//
// The deterministic core loop:
//
//   scheduled class
//     -> prepareAttendanceForClass   (session created/reused once)
//     -> sendAttendanceRequest       (ONE WhatsApp message per
//                                     student, DB-unique)
//     -> student taps a button       (webhook) -> processAttendanceReply
//     -> pending students            (no record row) -> staff review
//     -> finalizeAttendanceSession   (authoritative completion point)
//     -> evaluateAttendanceSaved     (reuses Phase 10 smart bring-up)
//
// Tenancy is non-negotiable: every read/write is scoped by an
// accountId derived from the authenticated server context (or, on the
// protected cron path, from the stored row itself). A foreign class,
// session, admission or conversation behaves like a nonexistent
// resource. Client-supplied identifiers are NEVER trusted.
//
// Determinism: ambiguous inbound text can never change attendance.
// Only exact interactive button payloads of the form
// `attendance_present:{class_id}` / `attendance_absent:{class_id}`
// update records, and only for the student who actually owns the
// conversation, in the class's own batch, for a not-cancelled class,
// inside the response window, and before finalization. Everything
// else stays pending.
//
// "Pending" is a first-class concept WITHOUT a status value: a
// roster student who has no attendance_records row IS pending.
// Non-response is never converted to absent.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { isValidUuid } from '../deals/validation'
import { findSession } from '../attendance/service'
import type { AttendanceStatus } from '../attendance/validation'
import { resolveStudentConversation } from '../communications/service'
import { engineSendInteractive } from '../automations/meta-send'
import type { InteractiveMessagePayload } from '../whatsapp/interactive'
import { evaluateAttendanceSaved } from '../smart-followups/triggers'
import type { ScheduledClassRow } from '../schedule/types'
import { requestDueDate, responseWindowCloseDate } from './constants'

// ------------------------------------------------------------
// Errors - same convention as attendance/fees/exams services.
// ------------------------------------------------------------

export class AttendanceAutomationValidationError extends Error {
  readonly status = 400 as const
  constructor(message: string) {
    super(message)
    this.name = 'AttendanceAutomationValidationError'
  }
}

export class AttendanceAutomationNotFoundError extends Error {
  readonly status = 404 as const
  constructor(message = 'Attendance session not found') {
    super(message)
    this.name = 'AttendanceAutomationNotFoundError'
  }
}

function throwDbError(what: string): never {
  throw new Error(`Failed to ${what}`)
}

/** True when a Postgres error is a UNIQUE-constraint violation. */
function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null
  if (!e) return false
  return (
    e.code === '23505' ||
    /duplicate key|unique constraint/i.test(e.message ?? '')
  )
}


// ------------------------------------------------------------
// Row contracts
// ------------------------------------------------------------

export interface AttendanceSessionAutomationRow {
  id: string
  account_id: string
  batch_id: string
  attendance_date: string
  status: string
  finalized_at: string | null
  finalized_by: string | null
}

export interface AttendanceRequestRow {
  id: string
  account_id: string
  scheduled_class_id: string
  admission_id: string
  conversation_id: string | null
  message_id: string | null
  status: 'pending' | 'sent' | 'failed' | 'expired'
  error: string | null
  sent_at: string | null
}

// ------------------------------------------------------------
// Shared lookups (always account-scoped)
// ------------------------------------------------------------

/** Load a scheduled class scoped to the account; foreign -> null. */
export async function findClassForAccount(
  db: SupabaseClient,
  accountId: string,
  classId: string,
): Promise<ScheduledClassRow | null> {
  const { data, error } = await db
    .from('scheduled_classes')
    .select('*, batch:batches(*, course:courses(*))')
    .eq('account_id', accountId)
    .eq('id', classId)
    .maybeSingle()
  if (error) throwDbError('load scheduled class')
  return (data as ScheduledClassRow | null) ?? null
}

/** Load a session scoped to the account; foreign -> null. */
export async function findSessionForAccount(
  db: SupabaseClient,
  accountId: string,
  sessionId: string,
): Promise<AttendanceSessionAutomationRow | null> {
  const { data, error } = await db
    .from('attendance_sessions')
    .select('id, account_id, batch_id, attendance_date, status, finalized_at, finalized_by')
    .eq('account_id', accountId)
    .eq('id', sessionId)
    .maybeSingle()
  if (error) throwDbError('load attendance session')
  return (data as AttendanceSessionAutomationRow | null) ?? null
}

/** Resolve the account's WhatsApp config owner (audit identity). */
export async function resolveAccountOwnerUserId(
  db: SupabaseClient,
  accountId: string,
): Promise<string | null> {
  const { data, error } = await db
    .from('whatsapp_config')
    .select('user_id')
    .eq('account_id', accountId)
    .limit(1)
    .maybeSingle()
  if (error) return null
  return (data as { user_id: string } | null)?.user_id ?? null
}

// ------------------------------------------------------------
// Session preparation
// ------------------------------------------------------------

export type PrepareOutcome =
  | { outcome: 'prepared'; sessionId: string }
  | { outcome: 'reused'; sessionId: string }
  | { outcome: 'already_linked'; sessionId: string }
  | { outcome: 'skipped_cancelled' }
  | { outcome: 'skipped_no_batch' }

/**
 * Create (or reuse) exactly one attendance session for a scheduled
 * class and link it. Idempotent: repeated calls with the same class
 * return the same session and never create duplicates (the
 * attendance_sessions UNIQUE(account, batch, date) constraint is the
 * backstop). Cancelled classes and batches missing from the account
 * are skipped - they never trigger anything downstream.
 */
export async function prepareAttendanceForClass(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  cls: ScheduledClassRow,
): Promise<PrepareOutcome> {
  if (cls.status === 'cancelled') return { outcome: 'skipped_cancelled' }

  // Batch ownership must hold for this account.
  const { data: batch, error: batchErr } = await db
    .from('batches')
    .select('id')
    .eq('account_id', accountId)
    .eq('id', cls.batch_id)
    .maybeSingle()
  if (batchErr) throwDbError('verify batch')
  if (!batch) return { outcome: 'skipped_no_batch' }

  // Already linked - nothing to do.
  if (cls.attendance_session_id) {
    return { outcome: 'already_linked', sessionId: cls.attendance_session_id }
  }

  // Reuse an existing manual session for the same batch+date rather
  // than creating a second attendance system.
  const existing = await findSession(db, accountId, cls.batch_id, cls.class_date)
  if (existing) {
    await linkClassToSession(db, accountId, cls.id, existing.id)
    return { outcome: 'reused', sessionId: existing.id }
  }

  const { data: sess, error: sessErr } = await db
    .from('attendance_sessions')
    .insert({
      account_id: accountId,
      batch_id: cls.batch_id,
      attendance_date: cls.class_date,
      created_by: userId,
    })
    .select('id')
    .single()
  if (sessErr && isUniqueViolation(sessErr)) {
    // Concurrent preparation lost the race - reuse the winner.
    const winner = await findSession(db, accountId, cls.batch_id, cls.class_date)
    if (!winner) throwDbError('prepare attendance session')
    await linkClassToSession(db, accountId, cls.id, winner.id)
    return { outcome: 'reused', sessionId: winner.id }
  }
  if (sessErr) throwDbError('create attendance session')
  await linkClassToSession(db, accountId, cls.id, sess.id)
  return { outcome: 'prepared', sessionId: sess.id }
}

/** Set the schedule -> session link idempotently. */
async function linkClassToSession(
  db: SupabaseClient,
  accountId: string,
  classId: string,
  sessionId: string,
): Promise<void> {
  const { error } = await db
    .from('scheduled_classes')
    .update({ attendance_session_id: sessionId })
    .eq('account_id', accountId)
    .eq('id', classId)
  if (error) throwDbError('link class to attendance session')
}

// ------------------------------------------------------------
// WhatsApp request
// ------------------------------------------------------------

/** Stable interactive payload used for EVERY attendance request. */
export function buildAttendanceRequestPayload(
  cls: ScheduledClassRow,
): InteractiveMessagePayload {
  const title =
    cls.title ||
    cls.subject ||
    cls.batch?.course?.name ||
    'Class'
  const batchLabel = cls.batch?.name ?? ''
  const time = `${cls.start_time} – ${cls.end_time}`
  const topicLine = cls.subject ? ` · ${cls.subject}` : ''
  return {
    kind: 'buttons',
    header: 'Class attendance',
    body: `${title}${topicLine}\n${batchLabel}${batchLabel ? ' · ' : ''}${time}\n\nDid you attend today's class?`,
    buttons: [
      { id: `attendance_present:${cls.id}`, title: 'Yes, I attended' },
      { id: `attendance_absent:${cls.id}`, title: 'I was absent' },
    ],
  }
}

/** True once the request delay (class end + delay) has elapsed. */
export function isRequestDue(
  cls: Pick<ScheduledClassRow, 'class_date' | 'end_time'>,
  now: Date = new Date(),
): boolean {
  const due = requestDueDate(cls.class_date, cls.end_time)
  if (Number.isNaN(due.getTime())) return false
  return now.getTime() >= due.getTime()
}

/** True while the response window is still open. */
export function isResponseWindowOpen(
  cls: Pick<ScheduledClassRow, 'class_date' | 'end_time'>,
  now: Date = new Date(),
): boolean {
  const close = responseWindowCloseDate(cls.class_date, cls.end_time)
  if (Number.isNaN(close.getTime())) return true
  return now.getTime() < close.getTime()
}

export type RequestOutcome =
  | { outcome: 'request_sent'; admissionId: string; requestId: string }
  | { outcome: 'already_sent'; admissionId: string; requestId: string }
  | { outcome: 'request_failed'; admissionId: string; error: string }
  | { outcome: 'no_contact'; admissionId: string }
  | { outcome: 'not_in_window'; admissionId: string }

/**
 * Send the WhatsApp attendance request to ONE student for ONE class,
 * exactly once.
 *
 * Idempotency is database-level: attendance_requests is UNIQUE
 * (account_id, scheduled_class_id, admission_id). A cron replay, a
 * retry, a second worker or a page refresh can never cause a student
 * to receive a second copy of the same request. A send failure records
 * a 'failed' request row (retryable by the next run) — it NEVER marks
 * the student absent.
 */
export async function sendAttendanceRequest(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  cls: ScheduledClassRow,
  admission: { id: string; contact_id: string | null },
): Promise<RequestOutcome> {
  if (!cls.attendance_session_id) return { outcome: 'not_in_window', admissionId: admission.id }
  if (!isRequestDue(cls) || !isResponseWindowOpen(cls)) {
    return { outcome: 'not_in_window', admissionId: admission.id }
  }
  if (cls.status === 'cancelled') {
    return { outcome: 'not_in_window', admissionId: admission.id }
  }

  // Already sent (or already attempted) for this class+student.
  const { data: existing, error: existingErr } = await db
    .from('attendance_requests')
    .select('id, status')
    .eq('account_id', accountId)
    .eq('scheduled_class_id', cls.id)
    .eq('admission_id', admission.id)
    .maybeSingle()
  if (existingErr) throwDbError('check attendance request')
  if (existing) {
    if (existing.status === 'failed') {
      // Explicit retry path: last attempt failed -> try again below.
    } else {
      return {
        outcome: 'already_sent',
        admissionId: admission.id,
        requestId: (existing as { id: string }).id,
      }
    }
  }

  // Resolve the account-scoped conversation (find-or-create, same path
  // as staff sends and Phase 10 automation).
  let conversationId: string
  const contactId = admission.contact_id
  try {
    conversationId = await resolveStudentConversation(db, accountId, userId, admission.id)
  } catch {
    await recordAttendanceRequest(
      db,
      accountId,
      cls.id,
      admission.id,
      'failed',
      'no conversation for student',
    )
    return { outcome: 'no_contact', admissionId: admission.id }
  }
  if (!contactId) {
    await recordAttendanceRequest(
      db,
      accountId,
      cls.id,
      admission.id,
      'failed',
      'student has no contact',
    )
    return { outcome: 'no_contact', admissionId: admission.id }
  }

  const payload = buildAttendanceRequestPayload(cls)

  try {
    const { whatsapp_message_id } = await engineSendInteractive({
      accountId,
      userId,
      conversationId,
      contactId,
      payload,
    })
    const requestId = await recordAttendanceRequest(
      db,
      accountId,
      cls.id,
      admission.id,
      'sent',
      null,
      conversationId,
      whatsapp_message_id,
    )
    return { outcome: 'request_sent', admissionId: admission.id, requestId }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await recordAttendanceRequest(
      db,
      accountId,
      cls.id,
      admission.id,
      'failed',
      message.slice(0, 500),
    )
    return { outcome: 'request_failed', admissionId: admission.id, error: message }
  }
}

/** Insert-or-update the per-student request row (UNIQUE-backed). */
async function recordAttendanceRequest(
  db: SupabaseClient,
  accountId: string,
  classId: string,
  admissionId: string,
  status: 'sent' | 'failed',
  errorText: string | null,
  conversationId?: string,
  messageId?: string,
): Promise<string> {
  const { data, error } = await db
    .from('attendance_requests')
    .upsert(
      {
        account_id: accountId,
        scheduled_class_id: classId,
        admission_id: admissionId,
        conversation_id: conversationId ?? null,
        message_id: messageId ?? null,
        status,
        error: errorText,
        ...(status === 'sent' ? { sent_at: new Date().toISOString() } : {}),
      },
      { onConflict: 'account_id,scheduled_class_id,admission_id' },
    )
    .select('id')
    .single()
  if (error) throwDbError('record attendance request')
  return (data as { id: string }).id
}

// ------------------------------------------------------------
// Student response (inbound WhatsApp button tap)
// ------------------------------------------------------------

export type AttendanceReplyOutcome =
  | { outcome: 'recorded'; status: AttendanceStatus; admissionId: string; sessionId: string }
  | { outcome: 'unrecognized' }
  | { outcome: 'invalid_class_id' }
  | { outcome: 'class_not_found' }
  | { outcome: 'cancelled_class' }
  | { outcome: 'no_session' }
  | { outcome: 'finalized' }
  | { outcome: 'window_closed' }
  | { outcome: 'not_in_batch' }
  | { outcome: 'already_recorded'; admissionId: string }

export interface AttendanceReplyInput {
  accountId: string
  userId: string
  contactId: string
  /** The interactive button id from the webhook (`interactiveReplyId`). */
  replyId: string
}

const REPLY_PATTERN = /^attendance_(present|absent):([a-zA-Z0-9-]+)$/

/**
 * Process a WhatsApp attendance button reply. Deterministic only:
 * the exact payload `attendance_present:{class_id}` /
 * `attendance_absent:{class_id}` can change attendance, and only for
 * the responding student (contact -> admission -> class.batch), for a
 * not-cancelled class, while the window is open and the session is not
 * finalised. Ambiguous text, forged ids and cross-tenant references
 * all fall through safely as no-ops — the student stays pending.
 *
 * The attendance record is inserted with `source='whatsapp'` and an
 * ON-CONFLICT no-op, so duplicate webhooks/duplicate taps are
 * idempotent and a staff member's existing manual mark is never
 * clobbered by an automated reply. When this reply is what creates
 * the record, Phase 10 smart follow-ups evaluate the now-authoritative
 * state (absence + low-attendance), deduped by automation_executions.
 */
export async function processAttendanceReply(
  db: SupabaseClient,
  input: AttendanceReplyInput,
): Promise<AttendanceReplyOutcome> {
  const match = REPLY_PATTERN.exec(String(input.replyId ?? ''))
  if (!match) return { outcome: 'unrecognized' }
  const status = match[1] as 'present' | 'absent'
  const classId = match[2]
  if (!isValidUuid(classId)) return { outcome: 'invalid_class_id' }

  // 1. The class must exist in THIS account (foreign = nonexistent).
  const cls = await findClassForAccount(db, input.accountId, classId)
  if (!cls) return { outcome: 'class_not_found' }
  if (cls.status === 'cancelled') return { outcome: 'cancelled_class' }

  // 2. The class must own a prepared session.
  if (!cls.attendance_session_id) return { outcome: 'no_session' }
  const session = await findSessionForAccount(db, input.accountId, cls.attendance_session_id)
  if (!session) return { outcome: 'no_session' }
  if (session.status === 'finalized') return { outcome: 'finalized' }

  // 3. The response window must still be open.
  if (!isResponseWindowOpen(cls)) return { outcome: 'window_closed' }

  // 4. The responding contact must be an ADMITTED student of THIS
  //    class's batch (never trust any client-provided admission id).
  const { data: admission, error: admErr } = await db
    .from('admissions')
    .select('id, status')
    .eq('account_id', input.accountId)
    .eq('contact_id', input.contactId)
    .eq('batch_id', cls.batch_id)
    .maybeSingle()
  if (admErr) throwDbError('resolve responding student')
  if (!admission || (admission as { status: string }).status === 'cancelled') {
    return { outcome: 'not_in_batch' }
  }
  const admissionId = (admission as { id: string }).id
  // 5. Record (insert-or-ignore — first one wins). The UNIQUE
  //    (account_id, session_id, admission_id) boundary makes duplicate
  //    webhooks no-ops and guarantees a staff member's manual mark is
  //    never clobbered by a duplicate or late WhatsApp reply.
  const { data: created, error: recErr } = await db
    .from('attendance_records')
    .upsert(
      {
        account_id: input.accountId,
        session_id: session.id,
        admission_id: admissionId,
        status,
        source: 'whatsapp',
      },
      { onConflict: 'account_id,session_id,admission_id', ignoreDuplicates: true },
    )
    .select('id')
  if (recErr) throwDbError('record attendance reply')

  // 6. Only a reply that actually CREATED the record makes the state
  //    newly authoritative -> evaluate smart follow-ups. Duplicate
  //    webhooks (conflict no-op) never re-trigger Phase 10 automations.
  if ((created ?? []).length > 0) {
    try {
      await evaluateAttendanceSaved(db, input.accountId, input.userId, {
        sessionId: session.id,
        date: session.attendance_date,
        records: [{ admission_id: admissionId, status }],
      })
    } catch (err) {
      console.error('[attendance-automation] follow-up evaluation failed:', err)
    }
  }

  return { outcome: 'recorded', status, admissionId, sessionId: session.id }
}

// ------------------------------------------------------------
// Finalization (staff review completes -> authoritative)
// ------------------------------------------------------------

export interface FinalizeResult {
  outcome: 'finalized' | 'already_finalized'
  sessionId: string
  addedRecords: number
}

/**
 * Mark an attendance session finalised. Idempotent: a session already
 * marked finalised returns `already_finalized` and nothing changes.
 * When `fillPendingPresent` is set, roster students with no record
 * (the pending queue) are confirmed present in one call — small
 * institutes bulk-confirm with a single click. After finalization the
 * session is closed to further WhatsApp replies (processAttendanceReply
 * returns 'finalized'). Corrections continue through the existing
 * authorized manual save path.
 */
export async function finalizeAttendanceSession(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  sessionId: string,
  opts: { fillPendingPresent?: boolean } = {},
): Promise<FinalizeResult> {
  const session = await findSessionForAccount(db, accountId, sessionId)
  if (!session) throw new AttendanceAutomationNotFoundError()
  if (session.status === 'finalized') {
    return { outcome: 'already_finalized', sessionId: session.id, addedRecords: 0 }
  }

  const addedRecords: Array<{ admission_id: string; status: AttendanceStatus }> = []

  if (opts.fillPendingPresent) {
    // Authoritative current roster for the session's batch.
    const roster = await loadRosterAdmissions(db, accountId, session.batch_id)
    const { data: existingRows, error: existingErr } = await db
      .from('attendance_records')
      .select('admission_id')
      .eq('account_id', accountId)
      .eq('session_id', session.id)
    if (existingErr) throwDbError('load existing attendance records')
    const recorded = new Set(
      (existingRows ?? []).map((r) => String((r as { admission_id: string }).admission_id)),
    )
    const pending = roster.filter((adm) => !recorded.has(adm.id))
    if (pending.length > 0) {
      const payload = pending.map((adm) => ({
        account_id: accountId,
        session_id: session.id,
        admission_id: adm.id,
        status: 'present' as const,
        source: 'staff' as const,
      }))
      const { error } = await db.from('attendance_records').upsert(payload, {
        onConflict: 'account_id,session_id,admission_id',
      })
      if (error) throwDbError('confirm pending students')
      for (const adm of pending) {
        addedRecords.push({ admission_id: adm.id, status: 'present' })
      }
    }
  }

  const { error } = await db
    .from('attendance_sessions')
    .update({
      status: 'finalized',
      finalized_at: new Date().toISOString(),
      finalized_by: userId,
    })
    .eq('account_id', accountId)
    .eq('id', session.id)
    .eq('status', 'active')
  if (error) throwDbError('finalize attendance session')

  // Anything this finalization confirmed becomes authoritative too.
  if (addedRecords.length > 0) {
    try {
      await evaluateAttendanceSaved(db, accountId, userId, {
        sessionId: session.id,
        date: session.attendance_date,
        records: addedRecords,
      })
    } catch (err) {
      console.error('[attendance-automation] follow-up evaluation failed:', err)
    }
  }

  return { outcome: 'finalized', sessionId: session.id, addedRecords: addedRecords.length }
}

/** Admitted students for a batch (the current authoritative roster). */
async function loadRosterAdmissions(
  db: SupabaseClient,
  accountId: string,
  batchId: string,
): Promise<Array<{ id: string; contact_id: string | null }>> {
  const { data, error } = await db
    .from('admissions')
    .select('id, contact_id')
    .eq('account_id', accountId)
    .eq('batch_id', batchId)
    .eq('status', 'admitted')
  if (error) throwDbError('load roster admissions')
  return (data ?? []) as Array<{ id: string; contact_id: string | null }>
}
// ------------------------------------------------------------
// Cron step (protected endpoint) - prepare + request
// ------------------------------------------------------------

export interface AttendanceCronResult {
  prepared: number
  skipped: number
  requested: number
  alreadySent: number
  sendFailures: number
  classesProcessed: number
}

/**
 * One bounded, idempotent pass over candidate scheduled classes:
 *
 *   1. prepare an attendance session for classes whose request delay
 *      has elapsed (create/reuse exactly one session, link it once),
 *   2. send the WhatsApp attendance request to each admitted roster
 *      student exactly once (attendance_requests UNIQUE), retrying
 *      only 'failed' rows.
 *
 * Safe to run concurrently or repeatedly: every write is guarded by a
 * DB uniqueness boundary, cancelled classes never trigger anything,
 * failed sends are recorded and never mark a student absent.
 */
export async function runAttendanceCronStep(
  db: SupabaseClient,
): Promise<AttendanceCronResult> {
  const now = new Date()

  // Bounded scan: classes scheduled/completed within the last two days
  // and today - the only ones that can be past their request delay or
  // inside their response window.
  const from = new Date(now)
  from.setDate(from.getDate() - 2)
  const to = new Date(now)
  to.setDate(to.getDate() + 1)
  const fromDate = from.toISOString().slice(0, 10)
  const toDate = to.toISOString().slice(0, 10)

  const { data: rows, error } = await db
    .from('scheduled_classes')
    .select(
      '*, batch:batches(*, course:courses(*)), attendance_session:attendance_sessions(status, finalized_at)',
    )
    .in('status', ['scheduled', 'completed'])
    .gte('class_date', fromDate)
    .lte('class_date', toDate)
    .order('class_date', { ascending: true })
    .limit(200)
  if (error) throwDbError('scan scheduled classes')

  const result: AttendanceCronResult = {
    prepared: 0,
    skipped: 0,
    requested: 0,
    alreadySent: 0,
    sendFailures: 0,
    classesProcessed: 0,
  }

  for (const raw of rows ?? []) {
    const cls = raw as ScheduledClassRow
    if (cls.status === 'cancelled') {
      result.skipped += 1
      continue
    }
    const accountId = cls.account_id
    // Cron runs with a service role: audit identity falls back to the
    // account's WhatsApp config owner.
    const userId = (await resolveAccountOwnerUserId(db, accountId)) ?? accountId

    // 1. Prepare once the request delay has elapsed (idempotent).
    if (!cls.attendance_session_id && isRequestDue(cls, now)) {
      const outcome = await prepareAttendanceForClass(db, accountId, userId, cls)
      if (outcome.outcome === 'prepared' || outcome.outcome === 'reused') {
        result.prepared += 1
      } else {
        result.skipped += 1
        continue
      }
      const reloaded = await findClassForAccount(db, accountId, cls.id)
      if (!reloaded || !reloaded.attendance_session_id) {
        result.skipped += 1
        continue
      }
      cls.attendance_session_id = reloaded.attendance_session_id
    }

    // 2. Send requests while the response window is open.
    if (!cls.attendance_session_id || !isResponseWindowOpen(cls, now)) continue
    result.classesProcessed += 1
    const roster = await loadRosterAdmissions(db, accountId, cls.batch_id)
    for (const admission of roster) {
      const outcome = await sendAttendanceRequest(db, accountId, userId, cls, admission)
      if (outcome.outcome === 'request_sent') result.requested += 1
      else if (outcome.outcome === 'already_sent') result.alreadySent += 1
      else if (outcome.outcome === 'request_failed' || outcome.outcome === 'no_contact') {
        result.sendFailures += 1
      }
    }
  }

  return result
}
// ------------------------------------------------------------
// Today's attendance operations overview
// ------------------------------------------------------------

export interface TodayAttendanceOverviewItem {
  classId: string
  title: string
  batchId: string
  batchName: string
  startTime: string
  endTime: string
  sessionId: string | null
  sessionStatus: string | null
  counts: { present: number; absent: number; late: number; pending: number }
  studentTotal: number
}

/**
 * One bounded overview of today's scheduled classes for the Attendance
 * operations screen: which classes are running, their session state
 * and the present/absent/late/pending counts. Pending = roster
 * students with no record row. Account-scoped; a class whose session
 * is foreign is simply excluded.
 */
export async function getTodayAttendanceOverview(
  db: SupabaseClient,
  accountId: string,
): Promise<TodayAttendanceOverviewItem[]> {
  const { todayLocalIsoDate } = await import('../admissions/ui')
  const { getTodaySchedule } = await import('../schedule/service')
  const date = todayLocalIsoDate()
  const classes = await getTodaySchedule(db, accountId, date)
  if (classes.length === 0) return []

  const batchIds = [...new Set(classes.map((c) => c.batch_id))]
  const sessionIds = classes
    .map((c) => c.attendance_session_id)
    .filter((x): x is string => Boolean(x))

  // Roster sizes per batch (current authoritative membership).
  const rosterByBatch: Record<string, number> = {}
  const { data: adms, error: admErr } = await db
    .from('admissions')
    .select('batch_id')
    .eq('account_id', accountId)
    .in('batch_id', batchIds)
    .eq('status', 'admitted')
  if (admErr) throwDbError('load roster counts')
  for (const a of adms ?? []) {
    const batchId = (a as { batch_id: string }).batch_id
    rosterByBatch[batchId] = (rosterByBatch[batchId] ?? 0) + 1
  }

  // Record counts per session (one query, not N+1).
  const countsBySession: Record<
    string,
    { present: number; absent: number; late: number }
  > = {}
  if (sessionIds.length > 0) {
    const { data: recs, error: recErr } = await db
      .from('attendance_records')
      .select('session_id, status')
      .eq('account_id', accountId)
      .in('session_id', sessionIds)
    if (recErr) throwDbError('load attendance counts')
    for (const r of recs ?? []) {
      const row = r as { session_id: string; status: 'present' | 'absent' | 'late' }
      const bucket = countsBySession[row.session_id] ?? { present: 0, absent: 0, late: 0 }
      bucket[row.status] += 1
      countsBySession[row.session_id] = bucket
    }
  }

  return classes.map((cls) => {
    const roster = rosterByBatch[cls.batch_id] ?? 0
    const counts = cls.attendance_session_id
      ? countsBySession[cls.attendance_session_id] ?? { present: 0, absent: 0, late: 0 }
      : { present: 0, absent: 0, late: 0 }
    const recorded = counts.present + counts.absent + counts.late
    return {
      classId: cls.id,
      title: cls.title || cls.subject || 'Class',
      batchId: cls.batch_id,
      batchName: cls.batch?.name ?? '',
      startTime: cls.start_time,
      endTime: cls.end_time,
      sessionId: cls.attendance_session_id,
      sessionStatus: cls.attendance_session?.status ?? null,
      counts: { ...counts, pending: Math.max(roster - recorded, 0) },
      studentTotal: roster,
    }
  })
}