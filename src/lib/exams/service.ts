// ============================================================
// Exam & results service - server-side operational exam management
// on top of the migration 045 schema.
//
// Distinct from the coaching CATALOG exams service (src/lib/coaching,
// migration 041): this module governs test events assigned to a
// batch, their subjects, student results and per-subject marks.
//
// Mirrors the architecture of src/lib/fees/service.ts:
//
//   - every operation takes an accountId derived from the
//     authenticated server context (never client-supplied),
//   - referenced entities are verified to belong to the account
//     before any write; foreign resources surface as 404,
//   - authoritative totals live here: exam_event_results stores
//     total_obtained / total_maximum at save time, so history views
//     never re-derive score math client-side,
//   - saves are UPSERTS keyed by the DB's UNIQUE constraints - no
//     destructive delete-all strategy; the only deletes are targeted
//     stale-mark removals when a student flips to absent.
//
// Money-style convention: NUMERIC columns come back as strings from
// Supabase and are normalised through toNumber() exactly like fees.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { isValidUuid } from '../deals/validation'
import {
  normalizeMark,
  validateCreateExamInput,
  validateResultRecords,
  type CreateExamInput,
  type SaveExamResultsInput,
} from './validation'

// Re-export input types so API routes import them from the service
// layer (same convention as the admissions/attendance services).
export type {
  CreateExamInput,
  SaveExamResultsInput,
  SubjectInput,
} from './validation'

// ------------------------------------------------------------
// Errors - same convention as attendance/fees services.
// ------------------------------------------------------------

export class ExamsValidationError extends Error {
  readonly status = 400 as const
  constructor(message: string) {
    super(message)
    this.name = 'ExamsValidationError'
  }
}

export class ExamsNotFoundError extends Error {
  readonly status = 404 as const
  constructor(message: string) {
    super(message)
    this.name = 'ExamsNotFoundError'
  }
}

export class ExamsConflictError extends Error {
  readonly status = 409 as const
  constructor(message: string) {
    super(message)
    this.name = 'ExamsConflictError'
  }
}

function throwDbError(what: string): never {
  throw new Error(`Failed to ${what}`)
}

/** True when a Postgres error is a UNIQUE-constraint violation. */
function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null
  if (!e) return false
  return e.code === '23505' || /duplicate key|unique constraint/i.test(e.message ?? '')
}

/**
 * Supabase hands NUMERIC columns back as strings; normalise safely.
 * All exam numerics are <= 2 decimals, which round-trip exactly.
 */
export function toNumber(value: unknown): number {
  const n = Number(value ?? 0)
  return Number.isFinite(n) ? n : 0
}

// ------------------------------------------------------------
// Row / response shapes
// ------------------------------------------------------------

export interface ExamEventRow {
  id: string
  account_id: string
  batch_id: string
  name: string
  exam_date: string
  status: 'scheduled' | 'completed' | 'cancelled'
  created_at: string
  /** Batch display context resolved via the FK embed. */
  batch?: { id: string; name: string } | null
}

export interface ExamSubjectRow {
  id: string
  exam_id: string
  name: string
  maximum_marks: number
}

export interface ExamResultRow {
  id: string
  admission_id: string
  absent: boolean
  /** NULL while absent - enforced by the DB CHECK. */
  total_obtained: number | null
  total_maximum: number
}

// ------------------------------------------------------------
// Internal fetch helpers - ownership enforced exactly once per path
// ------------------------------------------------------------

const EXAM_SELECT =
  'id, account_id, batch_id, name, exam_date, status, created_at, batch:batches(id, name)'

async function getExamRowOrThrow(
  db: SupabaseClient,
  accountId: string,
  examId: string,
): Promise<ExamEventRow> {
  const { data, error } = await db
    .from('exam_events')
    .select(EXAM_SELECT)
    .eq('account_id', accountId)
    .eq('id', examId)
    .maybeSingle()
  if (error) throwDbError('query the exam')
  if (!data) throw new ExamsNotFoundError('Exam not found')
  return data as unknown as ExamEventRow
}

async function getExamSubjects(
  db: SupabaseClient,
  accountId: string,
  examId: string,
): Promise<ExamSubjectRow[]> {
  const { data, error } = await db
    .from('exam_event_subjects')
    .select('id, exam_id, name, maximum_marks')
    .eq('account_id', accountId)
    .eq('exam_id', examId)
    .order('created_at', { ascending: true })
  if (error) throwDbError('query the exam subjects')
  return ((data ?? []) as unknown as Array<Record<string, unknown>>).map(
    (row) => ({
      id: String(row['id']),
      exam_id: String(row['exam_id']),
      name: String(row['name']),
      maximum_marks: toNumber(row['maximum_marks']),
    }),
  )
}

// ------------------------------------------------------------
// createExam
// ------------------------------------------------------------

/**
 * Create one exam event with its subjects.
 *
 * Flow: validate payload -> verify batch ownership -> insert the
 * exam -> insert subjects. If the subject insert fails, the exam row
 * is removed again (compensating delete, same convention as the
 * admissions service) so a caller never sees an exam with no
 * subjects. Duplicate batch/date/name combos surface as conflicts.
 */
export async function createExam(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  input: CreateExamInput,
): Promise<ExamEventRow & { subjects: ExamSubjectRow[] }> {
  const validationError = validateCreateExamInput(input)
  if (validationError) throw new ExamsValidationError(validationError)

  const batchId = String(input.batch_id)

  // Batch must exist inside THIS account.
  const { data: batch, error: batchErr } = await db
    .from('batches')
    .select('id')
    .eq('account_id', accountId)
    .eq('id', batchId)
    .maybeSingle()
  if (batchErr) throwDbError('query batches')
  if (!batch) throw new ExamsNotFoundError('Batch not found')

  const name = String(input.name).trim()
  const examDate = String(input.exam_date)
  const subjects = (input.subjects as Array<Record<string, unknown>>).map(
    (s) => ({
      name: String(s['name']).trim(),
      maximum_marks: Number(String(s['maximum_marks']).trim()),
    }),
  )

  const { data: examRow, error: examErr } = await db
    .from('exam_events')
    .insert({
      account_id: accountId,
      batch_id: batchId,
      name,
      exam_date: examDate,
      status: 'scheduled',
      created_by: userId,
    })
    .select(EXAM_SELECT)
    .single()
  if (examErr) {
    if (isUniqueViolation(examErr)) {
      throw new ExamsConflictError(
        'An exam with this name already exists for this batch on that date',
      )
    }
    throwDbError('create the exam')
  }

  const exam = examRow as unknown as ExamEventRow

  const { data: subjectRows, error: subjErr } = await db
    .from('exam_event_subjects')
    .insert(
      subjects.map((s) => ({
        account_id: accountId,
        exam_id: exam.id,
        name: s.name,
        maximum_marks: s.maximum_marks,
      })),
    )
    .select('id, exam_id, name, maximum_marks')
  if (subjErr || !subjectRows || subjectRows.length === 0) {
    // Compensating delete so no orphaned exam survives (the cascade
    // also removes any partial subject rows).
    await db
      .from('exam_events')
      .delete()
      .eq('account_id', accountId)
      .eq('id', exam.id)
    if (subjErr && isUniqueViolation(subjErr)) {
      throw new ExamsValidationError('duplicate subject names are not allowed')
    }
    throwDbError('create the exam subjects')
  }

  return {
    ...exam,
    subjects: (subjectRows as unknown as Array<Record<string, unknown>>).map(
      (row) => ({
        id: String(row['id']),
        exam_id: String(row['exam_id']),
        name: String(row['name']),
        maximum_marks: toNumber(row['maximum_marks']),
      }),
    ),
  }
}

// ------------------------------------------------------------
// listExams / getExamDetail
// ------------------------------------------------------------

export interface ExamListOptions {
  /** Optional batch filter; when provided it is validated first. */
  batchId?: string | null
}

/**
 * Account-scoped exam list, newest exam date first (ties broken by
 * newest creation). Includes batch display context via FK embed.
 */
export async function listExams(
  db: SupabaseClient,
  accountId: string,
  options: ExamListOptions = {},
): Promise<ExamEventRow[]> {
  let query = db
    .from('exam_events')
    .select(EXAM_SELECT)
    .eq('account_id', accountId)
  if (options.batchId != null && options.batchId !== '') {
    query = query.eq('batch_id', options.batchId)
  }
  const { data, error } = await query
    .order('exam_date', { ascending: false })
    .order('created_at', { ascending: false })
  if (error) throwDbError('query exams')
  return ((data ?? []) as unknown as ExamEventRow[]).map((row) => ({
    ...row,
  }))
}

/** Exam details + subjects - enough context for marks entry. */
export async function getExamDetail(
  db: SupabaseClient,
  accountId: string,
  examId: string,
): Promise<ExamEventRow & { subjects: ExamSubjectRow[] }> {
  const exam = await getExamRowOrThrow(db, accountId, examId)
  const subjects = await getExamSubjects(db, accountId, examId)
  return { ...exam, subjects }
}

// ------------------------------------------------------------
// getExamRoster
// ------------------------------------------------------------

/** One roster row for marks entry, merging admissions + saved state. */
export interface ExamRosterEntry {
  admission_id: string
  admission_status: string
  student_name: string | null
  student_phone: string | null
  /** True when a result row already exists and flags the student absent. */
  absent: boolean
  /** Whether any result has been saved for this student yet. */
  has_result: boolean
  total_obtained: number | null
  total_maximum: number | null
  /** Saved per-subject marks keyed by exam_event_subjects.id. */
  marks: Record<string, number>
}

export interface ExamRoster {
  exam: ExamEventRow
  subjects: ExamSubjectRow[]
  roster: ExamRosterEntry[]
}

/**
 * Students of the exam's batch merged with any existing results and
 * marks - supports both first-time entry and reopening/editing.
 * Ownership is enforced on the exam; batch membership comes from the
 * exam's own batch_id so out-of-batch students can never appear.
 */
export async function getExamRoster(
  db: SupabaseClient,
  accountId: string,
  examId: string,
): Promise<ExamRoster> {
  const exam = await getExamRowOrThrow(db, accountId, examId)
  const subjects = await getExamSubjects(db, accountId, examId)

  // Admissions belonging to the exam's batch (same embed pattern as
  // the attendance roster).
  const { data: admissions, error: admErr } = await db
    .from('admissions')
    .select('id, status, contact:contacts(id, name, phone)')
    .eq('account_id', accountId)
    .eq('batch_id', exam.batch_id)
  if (admErr) throwDbError('query the batch roster')

  // Existing results for this exam.
  const { data: results, error: resErr } = await db
    .from('exam_event_results')
    .select('id, admission_id, absent, total_obtained, total_maximum')
    .eq('account_id', accountId)
    .eq('exam_id', examId)
  if (resErr) throwDbError('query the exam results')

  const resultsByAdmission = new Map<string, Record<string, unknown>>()
  const resultIds: string[] = []
  for (const raw of (results ?? []) as unknown as Array<Record<string, unknown>>) {
    resultsByAdmission.set(String(raw['admission_id']), raw)
    resultIds.push(String(raw['id']))
  }

  // Existing subject marks for those results (single IN query).
  const marksByResult = new Map<string, Record<string, number>>()
  if (resultIds.length > 0) {
    const { data: markRows, error: markErr } = await db
      .from('exam_event_marks')
      .select('result_id, exam_subject_id, marks_obtained')
      .eq('account_id', accountId)
      .in('result_id', resultIds)
    if (markErr) throwDbError('query the exam marks')
    for (const raw of (markRows ?? []) as unknown as Array<
      Record<string, unknown>
    >) {
      const resultId = String(raw['result_id'])
      const bucket = marksByResult.get(resultId) ?? {}
      bucket[String(raw['exam_subject_id'])] = toNumber(raw['marks_obtained'])
      marksByResult.set(resultId, bucket)
    }
  }

  const roster: ExamRosterEntry[] = (
    (admissions ?? []) as unknown as Array<Record<string, unknown>>
  ).map((row) => {
    const admissionId = String(row['id'])
    const result = resultsByAdmission.get(admissionId)
    const contact = row['contact'] as
      | { name?: string | null; phone?: string | null }
      | null
    return {
      admission_id: admissionId,
      admission_status: String(row['status'] ?? 'admitted'),
      student_name: contact?.name ?? null,
      student_phone: contact?.phone ?? null,
      absent: result ? Boolean(result['absent']) : false,
      has_result: Boolean(result),
      total_obtained:
        result && result['total_obtained'] != null
          ? toNumber(result['total_obtained'])
          : null,
      total_maximum: result ? toNumber(result['total_maximum']) : null,
      marks: result ? (marksByResult.get(String(result['id'])) ?? {}) : {},
    }
  })

  return { exam, subjects, roster }
}

// ------------------------------------------------------------
// saveExamResults
// ------------------------------------------------------------

/**
 * Upsert results for one exam.
 *
 * Safety model (in order):
 *   1. payload validated structurally (duplicates, absent/marks
 *      consistency, unknown subjects) against the exam's OWN subject
 *      ids - a subject from another exam is simply not in that list,
 *   2. every admission is verified to belong to the exam's batch,
 *   3. every mark is compared against its subject's maximum,
 *   4. results are UPSERTED on (account_id, exam_id, admission_id) -
 *      existing rows update in place; nothing is deleted first,
 *   5. marks for present students are UPSERTED on
 *      (result_id, exam_subject_id); flipping a student to absent
 *      removes ONLY that student's stale mark rows.
 */
export async function saveExamResults(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  examId: string,
  payload: SaveExamResultsInput,
): Promise<{ saved_count: number; results: ExamResultRow[] }> {
  const exam = await getExamRowOrThrow(db, accountId, examId)
  const subjects = await getExamSubjects(db, accountId, examId)
  const subjectIds = subjects.map((s) => s.id)

  const structuralError = validateResultRecords(payload?.results, subjectIds)
  if (structuralError) throw new ExamsValidationError(structuralError)

  const records = payload.results as Array<Record<string, unknown>>

  // Batch membership: every admission in the payload must be one of
  // the exam batch's admissions within this account.
  const { data: batchAdmissions, error: admErr } = await db
    .from('admissions')
    .select('id')
    .eq('account_id', accountId)
    .eq('batch_id', exam.batch_id)
  if (admErr) throwDbError('query the batch roster')
  const batchAdmissionIds = new Set(
    ((batchAdmissions ?? []) as unknown as Array<Record<string, unknown>>).map(
      (row) => String(row['id']),
    ),
  )

  // Subject maximum lookup for the per-mark ceiling check.
  const maxBySubject = new Map(subjects.map((s) => [s.id, s.maximum_marks]))

  type ResultUpsert = {
    account_id: string
    exam_id: string
    admission_id: string
    absent: boolean
    total_obtained: number | null
    total_maximum: number
    entered_by: string
  }
  const resultUpserts: ResultUpsert[] = []
  /** Normalised marks per admission, resolved to result ids later. */
  const marksByAdmission = new Map<string, Array<[string, number]>>()

  for (const record of records) {
    const admissionId = String(record['admission_id'])
    if (!batchAdmissionIds.has(admissionId)) {
      throw new ExamsValidationError(
        'one or more students do not belong to the exam batch',
      )
    }
    const absent = Boolean(record['absent'])
    const totalMaximum =
      Math.round(
        subjects.reduce((sum, s) => sum + s.maximum_marks, 0) * 100,
      ) / 100
    let totalObtained: number | null = null

    if (!absent) {
      const markMap = record['marks'] as Record<string, unknown>
      const pairs: Array<[string, number]> = []
      let obtainedSum = 0
      for (const subjectId of subjectIds) {
        const value = normalizeMark(markMap[subjectId])
        if (value > (maxBySubject.get(subjectId) ?? 0)) {
          throw new ExamsValidationError(
            `marks exceed a subject's maximum marks (student ${admissionId})`,
          )
        }
        pairs.push([subjectId, value])
        obtainedSum += value
      }
      totalObtained = Math.round(obtainedSum * 100) / 100
      marksByAdmission.set(admissionId, pairs)
    }

    resultUpserts.push({
      account_id: accountId,
      exam_id: exam.id,
      admission_id: admissionId,
      absent,
      total_obtained: totalObtained,
      total_maximum: totalMaximum,
      entered_by: userId,
    })
  }

  // Upsert results - UNIQUE(account_id, exam_id, admission_id) makes
  // this repeatable; existing rows update in place.
  const { error: upsertErr } = await db
    .from('exam_event_results')
    .upsert(resultUpserts, { onConflict: 'account_id,exam_id,admission_id' })
  if (upsertErr) throwDbError('save the exam results')

  // Re-read the saved rows so marks can reference real result ids.
  const { data: savedRows, error: refetchErr } = await db
    .from('exam_event_results')
    .select('id, admission_id, absent, total_obtained, total_maximum')
    .eq('account_id', accountId)
    .eq('exam_id', exam.id)
    .in('admission_id', resultUpserts.map((r) => r.admission_id))
  if (refetchErr) throwDbError('reload the saved results')
  const saved = (savedRows ?? []) as unknown as Array<Record<string, unknown>>

  const marksRows: Array<{
    account_id: string
    result_id: string
    exam_subject_id: string
    marks_obtained: number
  }> = []
  for (const record of records) {
    if (Boolean(record['absent'])) continue
    const admissionId = String(record['admission_id'])
    const resultId = saved.find(
      (row) => String(row['admission_id']) === admissionId,
    )
    if (!resultId) continue
    const pairs = marksByAdmission.get(admissionId) ?? []
    for (const [subjectId, value] of pairs) {
      marksRows.push({
        account_id: accountId,
        result_id: String(resultId['id']),
        exam_subject_id: subjectId,
        marks_obtained: value,
      })
    }
  }
  if (marksRows.length > 0) {
    const { error: marksErr } = await db
      .from('exam_event_marks')
      .upsert(marksRows, { onConflict: 'result_id,exam_subject_id' })
    if (marksErr) throwDbError('save the subject marks')
  }

  // Targeted stale-mark cleanup ONLY for students now marked absent -
  // never a delete-all of the exam's results or marks.
  const absentResultIds = saved
    .filter((row) => Boolean(row['absent']))
    .map((row) => String(row['id']))
  if (absentResultIds.length > 0) {
    const { error: delErr } = await db
      .from('exam_event_marks')
      .delete()
      .eq('account_id', accountId)
      .in('result_id', absentResultIds)
    if (delErr) throwDbError('clear absent students subject marks')
  }

  return {
    saved_count: resultUpserts.length,
    results: saved.map((row) => ({
      id: String(row['id']),
      admission_id: String(row['admission_id']),
      absent: Boolean(row['absent']),
      total_obtained:
        row['total_obtained'] == null ? null : toNumber(row['total_obtained']),
      total_maximum: toNumber(row['total_maximum']),
    })),
  }
}

// ------------------------------------------------------------
// getStudentExamHistory
// ------------------------------------------------------------

/** One row of a student's exam history (newest exam date first). */
export interface ExamHistoryRow {
  exam_id: string
  exam_name: string
  exam_date: string
  batch_name: string | null
  absent: boolean
  total_obtained: number | null
  total_maximum: number | null
  /** Whole-number percentage; null when absent or maximum is zero. */
  percentage: number | null
}

/**
 * A student's exam history, newest first. Totals come from the stored
 * result rows; percentage is derived here (never client-side) with an
 * explicit null for absent students and zero-maximum exams.
 */
export async function getStudentExamHistory(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
): Promise<ExamHistoryRow[]> {
  if (!isValidUuid(admissionId)) {
    throw new ExamsValidationError('admission ID is required')
  }

  // Ownership check - unknown/foreign admissions are a plain 404.
  const { data: admission, error: admErr } = await db
    .from('admissions')
    .select('id')
    .eq('account_id', accountId)
    .eq('id', admissionId)
    .maybeSingle()
  if (admErr) throwDbError('query admissions')
  if (!admission) throw new ExamsNotFoundError('Admission not found')

  const { data: results, error: resErr } = await db
    .from('exam_event_results')
    .select('exam_id, absent, total_obtained, total_maximum')
    .eq('account_id', accountId)
    .eq('admission_id', admissionId)
  if (resErr) throwDbError('query the exam results')

  const rows = (results ?? []) as unknown as Array<Record<string, unknown>>
  if (rows.length === 0) return []

  // Resolve exam context in one IN query (no relationship embeds -
  // same robustness choice as getStudentHistory in attendance).
  const examIds = [...new Set(rows.map((row) => String(row['exam_id'])))]
  const { data: exams, error: examErr } = await db
    .from('exam_events')
    .select('id, name, exam_date, batch_id')
    .eq('account_id', accountId)
    .in('id', examIds)
  if (examErr) throwDbError('query the exams')
  const examById = new Map(
    ((exams ?? []) as unknown as Array<Record<string, unknown>>).map((e) => [
      String(e['id']),
      e,
    ]),
  )

  // Resolve batch names in one more IN query.
  const batchIds = [
    ...new Set(
      ((exams ?? []) as unknown as Array<Record<string, unknown>>)
        .map((e) => String(e['batch_id']))
        .filter((b) => b !== 'undefined'),
    ),
  ]
  const batchNames = new Map<string, string>()
  if (batchIds.length > 0) {
    const { data: batches, error: batchErr } = await db
      .from('batches')
      .select('id, name')
      .in('id', batchIds)
    if (batchErr) throwDbError('query the batches')
    for (const b of (batches ?? []) as unknown as Array<
      Record<string, unknown>
    >) {
      batchNames.set(String(b['id']), String(b['name']))
    }
  }

  const history: ExamHistoryRow[] = []
  for (const row of rows) {
    const exam = examById.get(String(row['exam_id']))
    if (!exam) continue // cascade-deleted exam; nothing to show
    const absent = Boolean(row['absent'])
    const totalMaximum =
      row['total_maximum'] == null ? null : toNumber(row['total_maximum'])
    const totalObtained =
      row['total_obtained'] == null ? null : toNumber(row['total_obtained'])
    history.push({
      exam_id: String(exam['id']),
      exam_name: String(exam['name']),
      exam_date: String(exam['exam_date']),
      batch_name: batchNames.get(String(exam['batch_id'])) ?? null,
      absent,
      total_obtained: absent ? null : totalObtained,
      total_maximum: absent ? null : totalMaximum,
      percentage:
        !absent && totalObtained != null && totalMaximum != null && totalMaximum > 0
          ? Math.round((totalObtained / totalMaximum) * 100)
          : null,
    })
  }

  return sortExamHistoryDesc(history)
}

/**
 * Newest exam date first ('YYYY-MM-DD' compares correctly as a plain
 * string); ties broken by exam name. Exported for reuse by the UI's
 * local state juggling. Input never mutated.
 */
export function sortExamHistoryDesc(
  rows: readonly ExamHistoryRow[],
): ExamHistoryRow[] {
  return [...rows].sort((a, b) => {
    if (a.exam_date !== b.exam_date) {
      return a.exam_date < b.exam_date ? 1 : -1
    }
    return a.exam_name.localeCompare(b.exam_name)
  })
}