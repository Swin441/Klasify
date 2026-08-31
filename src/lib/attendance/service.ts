import type { SupabaseClient } from '@supabase/supabase-js'
import {
  validateAttendanceDate,
  validateAttendanceSaveInput,
  type AttendanceRecordInput,
  type AttendanceStatus,
} from './validation'

export type AttendanceSaveResult = { sessionId: string }

/**
 * Service‑layer errors closely match patterns used by other services (e.g. admissions).  They are used in API routes to map to appropriate HTTP status codes.
 */
export class AttendanceValidationError extends Error {
  readonly status = 400 as const
  constructor(message: string) {
    super(message)
    this.name = 'AttendanceValidationError'
  }
}

export class AttendanceNotFoundError extends Error {
  readonly status = 404 as const
  constructor(message: string) {
    super(message)
    this.name = 'AttendanceNotFoundError'
  }
}

/**
 * Minimal attendance-session shape surfaced by service lookups. Typed
 * explicitly (Phase 15) so callers never rely on untyped rows.
 */
export type AttendanceSessionLookup = {
  id: string
  account_id: string
  batch_id: string
  attendance_date: string
  status: string
  finalized_at: string | null
}

/** Admission row embedded with the student contact for roster building. */
type RosterAdmissionContact = { name: string | null; phone: string | null }
type RosterAdmissionRow = {
  id: string
  status: string | null
  /** Postgrest may embed a to-one relation as an object or singleton array. */
  contact: RosterAdmissionContact | RosterAdmissionContact[] | null
}

/**
 * Find an attendance session by account, batch and date.
 */
export async function findSession(
  db: SupabaseClient,
  accountId: string,
  batchId: string,
  date: string,
): Promise<AttendanceSessionLookup | null> {
  const { data, error } = await db
    .from('attendance_sessions')
    .select('*')
    .eq('account_id', accountId)
    .eq('batch_id', batchId)
    .eq('attendance_date', date)
    .maybeSingle()
  if (error) throw new Error('Failed to query attendance_sessions')
  return data ?? null
}

/**
 * Explicit roster row contract returned by `getRosterWithAttendance`.
 *
 * Admission data and attendance data are deliberately kept apart:
 * `admission_status` is the admission lifecycle value ('admitted' |
 * 'cancelled'), while `attendance_status` is the mark for the
 * requested date ('present' | 'absent' | 'late'). They can never
 * overwrite each other because they are distinct fields.
 */
export type RosterEntryRow = {
  admission_id: string
  admission_status: string
  student_name: string | null
  student_phone: string | null
  attendance_status: AttendanceStatus
  /**
   * Phase 15: true when the student has NO attendance record for the
   * session — they are Pending (sent the WhatsApp request but have not
   * confirmed, or were never marked). Never auto-converted to absent.
   */
  pending: boolean
}

/**
 * Retrieve roster for a batch/session.
 */
export async function getRosterWithAttendance(
  db: SupabaseClient,
  accountId: string,
  batchId: string,
  date: string,
): Promise<{ session: AttendanceSessionLookup | null; roster: Array<RosterEntryRow> }> {
  const dateErr = validateAttendanceDate(date)
  if (dateErr) throw new AttendanceValidationError(dateErr)

  // Verify batch ownership
  const { data: batch, error: batchErr } = await db
    .from('batches')
    .select('id')
    .eq('account_id', accountId)
    .eq('id', batchId)
    .maybeSingle()
  if (batchErr) throw new Error('Failed to query batches')
  if (!batch) throw new AttendanceNotFoundError('Batch not found')

  // Load admissions for this account/batch, embedding the student's
  // contact (same FK-embedding pattern as the admissions service) so
  // callers get display names straight from this single query.
  const { data: admissions, error: admErr } = await db
    .from('admissions')
    .select('id, status, contact:contacts(id, name, phone)')
    .eq('account_id', accountId)
    .eq('batch_id', batchId)
  if (admErr) throw new Error('Failed to query admissions')

  const session = await findSession(db, accountId, batchId, date)
  const attendanceMap: Map<string, string> = new Map()
  if (session) {
    const { data: records, error: recErr } = await db
      .from('attendance_records')
      .select('admission_id,status')
      .eq('account_id', accountId)
      .eq('session_id', session.id)
    if (recErr) throw new Error('Failed to query attendance_records')
    for (const r of records ?? []) {
      attendanceMap.set(r.admission_id, r.status)
    }
  }
  const roster = admissions.map((adm: RosterAdmissionRow): RosterEntryRow => {
    const rawContact = adm.contact
    const contact = Array.isArray(rawContact) ? (rawContact[0] ?? null) : rawContact
    const hasRecord = attendanceMap.has(adm.id)
    return {
      admission_id: adm.id,
      admission_status: String(adm.status ?? ''),
      student_name: contact?.name ?? null,
      student_phone: contact?.phone ?? null,
      attendance_status: (attendanceMap.get(adm.id) ?? 'present') as AttendanceStatus,
      pending: !hasRecord,
    }
  })
  return { session, roster }
}

/**
 * Persist attendance session & records.
 */
export async function saveAttendance(
  db: SupabaseClient,
  accountId: string,
  batchId: string,
  date: string,
  records: AttendanceRecordInput[],
): Promise<AttendanceSaveResult> {
  const payloadErr = validateAttendanceSaveInput({ date, records })
  if (payloadErr) throw new AttendanceValidationError(payloadErr)

  // Verify batch exists
  const { data: batch, error: batchErr } = await db
    .from('batches')
    .select('id')
    .eq('account_id', accountId)
    .eq('id', batchId)
    .maybeSingle()
  if (batchErr) throw new Error('Failed to query batches')
  if (!batch) throw new AttendanceNotFoundError('Batch not found')

  // Verify submissions belong to this account & batch
  const { data: admissions, error: admFetchErr } = await db
    .from('admissions')
    .select('id')
    .eq('account_id', accountId)
    .eq('batch_id', batchId)
  if (admFetchErr) throw new Error('Failed to query admissions')
  const admissionIds = new Set(admissions.map((a: { id: string }) => a.id))
  for (const rec of records) {
    if (!admissionIds.has(rec.admission_id)) {
      throw new AttendanceValidationError(`admission_id ${rec.admission_id} not part of batch`)
    }
  }

  // Upsert session
  let session: { id: string } | null = await findSession(db, accountId, batchId, date)
  if (!session) {
    const { data: sessData, error: sessErr } = await db
      .from('attendance_sessions')
      .insert({
        account_id: accountId,
        batch_id: batchId,
        attendance_date: date,
        created_by: accountId,
      })
      .select('id')
      .single()
    if (sessErr) throw new Error('Failed to insert attendance_session')
    session = sessData
  }

  const upsertPayload = records.map((rec) => ({
    account_id: accountId,
    session_id: session.id,
    admission_id: rec.admission_id,
    status: rec.status,
  }))
  const { error: upErr } = await db
    .from('attendance_records')
    .upsert(upsertPayload, { onConflict: 'account_id,session_id,admission_id' })
  if (upErr) throw new Error('Failed to upsert attendance_records')
  return { sessionId: session.id }
}

/**
 * One row of a student's attendance history, as returned by
 * `getStudentHistory` and GET /api/attendance/students/[admissionId]/history.
 */
export interface AttendanceHistoryRow {
  session_date: string
  status: AttendanceStatus
  marked_at: string
}

/**
 * History for a student.
 */
export async function getStudentHistory(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
): Promise<Array<AttendanceHistoryRow>> {
  // Verify admission
  const { data: adm, error: admErr } = await db
    .from('admissions')
    .select('id')
    .eq('account_id', accountId)
    .eq('id', admissionId)
    .maybeSingle()
  if (admErr) throw new Error('Failed to query admissions')
  if (!adm) throw new AttendanceNotFoundError('Admission not found')

  // Fetch records
  const { data: records, error: recErr } = await db
    .from('attendance_records')
    .select('session_id,status,marked_at')
    .eq('account_id', accountId)
    .eq('admission_id', admissionId)
  if (recErr) throw new Error('Failed to query attendance_records')
  const sessionIds = records.map((r: { session_id: string }) => r.session_id)
  const { data: sessions, error: sessErr } = await db
    .from('attendance_sessions')
    .select('id,attendance_date')
    .in('id', sessionIds)
  if (sessErr) throw new Error('Failed to query attendance_sessions')
  const sessionMap = new Map<string, string>()
  for (const s of sessions ?? []) {
    sessionMap.set(s.id, s.attendance_date)
  }
  return records.map((r: { session_id: string; status: AttendanceStatus; marked_at: string }) => ({
    session_date: sessionMap.get(r.session_id) ?? '',
    status: r.status,
    marked_at: r.marked_at,
  }))
}
