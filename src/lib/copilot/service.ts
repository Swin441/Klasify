// ============================================================
// AI Copilot — service (server-side orchestration).
//
// Architecture:
//   User question
//     ↓  classifyIntent  (pure keyword routing from validation.ts)
//     ↓  retrieveCopilotData  (account-scoped, bounded queries)
//     ↓  formatContext  (serialise data into a prompt-safe string)
//     ↓  generateReply  (existing AI provider abstraction)
//     ↓  parseCopilotResponse  (validate/coerce model output)
//     ↓  CopilotResponse
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'
import { AiError, type ChatMessage } from '@/lib/ai/types'
import { COPILOT_SYSTEM_PROMPT, JSON_FORMAT_INSTRUCTION } from './prompts'
import { classifyIntent, validateMessage, parseCopilotResponse } from './validation'
import { DEFAULT_RANGE } from '@/lib/intelligence/validation'
import { getInstituteOverview } from '@/lib/intelligence/service'
import { roundMoney } from '@/lib/intelligence/ui'
import { formatCompactNumber } from '@/lib/currency'
// Phase 14: today's classes for schedule-domain questions
import { getTodaySchedule } from '@/lib/schedule/service'
import type { ScheduledClassRow } from '@/lib/schedule/types'
import type { CopilotResponse, CopilotDomain } from './types'
import { CopilotError } from './types'

/** Output token budget for copilot answers (larger than draft replies). */
const COPILOT_MAX_OUTPUT_TOKENS = 4096

/** Bounded limits for targeted domain queries. */
const BATCH_ATTENDANCE_LIMIT = 20
const OUTSTANDING_STUDENTS_LIMIT = 20
const EXAM_RESULTS_LIMIT = 20
const PENDING_FOLLOWUPS_LIMIT = 20

/** Re-export for tests. */
export { classifyIntent }

// ------------------------------------------------------------
// Bounded data types for targeted queries
// ------------------------------------------------------------

export interface BatchAttendanceRow {
  batchName: string
  percentage: number | null
  present: number
  late: number
  absent: number
}

export interface OutstandingStudentRow {
  studentName: string | null
  batchName: string | null
  outstanding: number
  paymentStatus: string
}

export interface ExamResultRow {
  studentName: string | null
  batchName: string | null
  percentage: number
  absent: boolean
}

export interface FollowUpItemRow {
  title: string
  dueAt: string | null
  isOverdue: boolean
  studentName: string | null
  status: string
}

/**
 * All data retrieved for the current question. Each field is `null`
 * when its domain wasn't requested or returned no data — callers
 * must check before serializing.
 */
export interface CopilotData {
  overview: Awaited<ReturnType<typeof getInstituteOverview>> | null
  batchAttendance: BatchAttendanceRow[] | null
  outstandingStudents: OutstandingStudentRow[] | null
  latestExamResults: ExamResultRow[] | null
  latestExamName: string | null
  pendingFollowUps: FollowUpItemRow[] | null
  /** Phase 14: today's classes for schedule-domain questions. */
  todaySchedule: ScheduledClassRow[] | null
}

// ------------------------------------------------------------
// Retrieval — account-scoped, bounded, parallelised
// ------------------------------------------------------------

/**
 * Fetch every domain whose data is needed for the current question.
 *
 * Reuses `getInstituteOverview` as the primary source. Targeted
 * queries run only for domains that need more detail than the overview
 * provides. Everything is bounded to fixed limits.
 */
export async function retrieveCopilotData(
  db: SupabaseClient,
  accountId: string,
  domains: CopilotDomain[],
): Promise<CopilotData> {
  const overviewP = getInstituteOverview(db, accountId, { range: DEFAULT_RANGE })

  const needsAttendance = domains.includes('attendance')
  const needsFees = domains.includes('fees')
  const needsExams = domains.includes('exams')
  const needsFollowUps = domains.includes('followups')
  const needsStudents = domains.includes('students')
  // Phase 14: schedule domain needs today's classes (bounded server-side)
  const needsSchedule = domains.includes('schedule')

  const batchP =
    needsAttendance || needsStudents ? fetchBatchAttendance(db, accountId) : Promise.resolve(null)

  const outstandingP =
    needsFees || needsStudents ? fetchOutstandingStudents(db, accountId) : Promise.resolve(null)

  const examP = needsExams ? fetchLatestExamResults(db, accountId) : Promise.resolve(null)

  const followUpsP =
    needsFollowUps || needsStudents ? fetchPendingFollowUps(db, accountId) : Promise.resolve(null)

  // Today's classes — bounded to a single day's records by the schedule
  // service. A failure resolves to null so it never breaks the copilot.
  const scheduleP = needsSchedule
    ? getTodaySchedule(db, accountId, new Date().toISOString().slice(0, 10)).catch(() => null)
    : Promise.resolve(null)

  const [overview, batchAttendance, outstandingStudents, examData, pendingFollowUps, todaySchedule] =
    await Promise.all([
      overviewP.catch(() => null),
      batchP.catch(() => null),
      outstandingP.catch(() => null),
      examP.catch(() => null),
      followUpsP.catch(() => null),
      scheduleP.catch(() => null),
    ])

  return {
    overview,
    batchAttendance,
    outstandingStudents,
    latestExamResults: examData?.results ?? null,
    latestExamName: examData?.examName ?? null,
    pendingFollowUps,
    todaySchedule,
  }
}

/** Batch-level attendance: percentage per active batch. */
async function fetchBatchAttendance(
  db: SupabaseClient,
  accountId: string,
): Promise<BatchAttendanceRow[]> {
  const now = new Date()
  const start = new Date(now)
  start.setUTCDate(now.getUTCDate() - 30)
  const startKey = start.toISOString().slice(0, 10)
  const endKey = now.toISOString().slice(0, 10)

  const { data: sessions, error: sErr } = await db
    .from('attendance_sessions')
    .select('id, batch_id, attendance_date, batches!inner(name)')
    .eq('account_id', accountId)
    .gte('attendance_date', startKey)
    .lte('attendance_date', endKey)

  if (sErr || !sessions || sessions.length === 0) return []

  const sessionIds = sessions.map((s) => s.id)
  const batchNames = new Map<string, string>()
  /** sessionId -> batchId, so record aggregation avoids an O(n·m) scan. */
  const sessionBatches = new Map<string, string>()
  for (const s of sessions) {
    if (!s.batch_id) continue
    const b = s.batches as { name?: string } | null
    batchNames.set(s.batch_id, b?.name ?? 'Unnamed batch')
    sessionBatches.set(s.id, s.batch_id)
  }

  const { data: records, error: rErr } = await db
    .from('attendance_records')
    .select('session_id, admission_id, status')
    .eq('account_id', accountId)
    .in('session_id', sessionIds)

  if (rErr || !records) return []

  const byBatch = new Map<string, { present: number; late: number; absent: number }>()
  for (const r of records) {
    const batchId = sessionBatches.get(r.session_id)
    if (!batchId) continue
    const agg = byBatch.get(batchId) ?? { present: 0, late: 0, absent: 0 }
    if (r.status === 'present') agg.present++
    else if (r.status === 'late') agg.late++
    else agg.absent++
    byBatch.set(batchId, agg)
  }

  const results: BatchAttendanceRow[] = []
  for (const [batchId, agg] of byBatch) {
    const total = agg.present + agg.late + agg.absent
    const percentage = total > 0 ? (agg.present + agg.late) / total * 100 : null
    results.push({
      batchName: batchNames.get(batchId) ?? 'Unnamed batch',
      percentage,
      present: agg.present,
      late: agg.late,
      absent: agg.absent,
    })
  }

  // Deterministic ordering: weakest batch first; hard cap keeps the
  // context block small even for institutes with many batches.
  return results
    .sort((a, b) => (a.percentage ?? 0) - (b.percentage ?? 0))
    .slice(0, BATCH_ATTENDANCE_LIMIT)
}

/** Top outstanding students by balance (active admissions only). */
async function fetchOutstandingStudents(
  db: SupabaseClient,
  accountId: string,
): Promise<OutstandingStudentRow[]> {
  const { data, error } = await db
    .from('admissions')
    .select('id, total_fee, amount_paid, payment_status, contact(name), batch(name)')
    .eq('account_id', accountId)
    .eq('status', 'admitted')
    .not('total_fee', 'is', null)
    .gt('total_fee', 0)
    .order('total_fee', { ascending: false })
    .limit(OUTSTANDING_STUDENTS_LIMIT)

  if (error || !data) return []

  return data
    .map((a) => {
      const expected = Number(a.total_fee) || 0
      const paid = Number(a.amount_paid) || 0
      const outstanding = roundMoney(Math.max(expected - paid, 0))
      const contact = a.contact as { name?: string | null } | null
      const batch = a.batch as { name?: string | null } | null
      return {
        studentName: contact?.name ?? null,
        batchName: batch?.name ?? null,
        outstanding,
        paymentStatus: a.payment_status,
      }
    })
    .filter((s) => s.outstanding > 0)
    .slice(0, OUTSTANDING_STUDENTS_LIMIT)
}

/** Per-student results for the most recent exam event with results. */
async function fetchLatestExamResults(
  db: SupabaseClient,
  accountId: string,
): Promise<{ results: ExamResultRow[]; examName: string | null }> {
  const { data: examEvent, error: eErr } = await db
    .from('exam_events')
    .select('id, name, exam_date')
    .eq('account_id', accountId)
    .gte('exam_date', new Date(Date.now() - 180 * 24 * 3600 * 1000).toISOString().slice(0, 10))
    .order('exam_date', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (eErr || !examEvent) return { results: [], examName: null }

  const { data: results, error: rErr } = await db
    .from('exam_event_results')
    .select('admission_id, absent, total_obtained, total_maximum')
    .eq('account_id', accountId)
    .eq('exam_id', examEvent.id)
    .limit(EXAM_RESULTS_LIMIT)

  if (rErr || !results || results.length === 0) {
    return { results: [], examName: examEvent.name }
  }

  const admissionIds = results.map((r) => r.admission_id).filter((id): id is string => !!id)
  const { data: admissions, error: aErr } = await db
    .from('admissions')
    .select('id, contact(name), batch(name)')
    .eq('account_id', accountId)
    .in('id', admissionIds)

  if (aErr) console.error('[copilot] admission lookup for exam results:', aErr)

  const studentMap = new Map<string, { name: string | null; batch: string | null }>()
  for (const a of admissions ?? []) {
    const contact = a.contact as { name?: string | null } | null
    const batch = a.batch as { name?: string | null } | null
    studentMap.set(a.id, { name: contact?.name ?? null, batch: batch?.name ?? null })
  }

  const formatted: ExamResultRow[] = results.map((r) => {
    const student = studentMap.get(r.admission_id)
    const obtained = Number(r.total_obtained) || 0
    const maximum = Number(r.total_maximum) || 1
    const percentage = maximum > 0 ? (obtained / maximum) * 100 : 0
    return {
      studentName: student?.name ?? null,
      batchName: student?.batch ?? null,
      percentage: Math.round(percentage * 10) / 10,
      absent: !!r.absent,
    }
  })

  return { results: formatted.slice(0, EXAM_RESULTS_LIMIT), examName: examEvent.name }
}

/** Pending follow-ups with overdue detection. */
async function fetchPendingFollowUps(
  db: SupabaseClient,
  accountId: string,
): Promise<FollowUpItemRow[]> {
  const now = new Date().toISOString()

  const { data, error } = await db
    .from('automation_follow_ups')
    .select('id, title, due_at, status, message_status, admission_id')
    .eq('account_id', accountId)
    .eq('status', 'pending')
    .order('due_at', { ascending: true })
    .limit(PENDING_FOLLOWUPS_LIMIT)

  if (error || !data || data.length === 0) return []

  const admissionIds = data.map((r) => r.admission_id).filter((id): id is string => !!id)
  const { data: admissions, error: aErr } = await db
    .from('admissions')
    .select('id, contact(name)')
    .eq('account_id', accountId)
    .in('id', admissionIds)

  if (aErr) console.error('[copilot] admission lookup for follow-ups:', aErr)

  const studentMap = new Map<string, string | null>()
  for (const a of admissions ?? []) {
    const contact = a.contact as { name?: string | null } | null
    studentMap.set(a.id, contact?.name ?? null)
  }

  return data.map((r) => ({
    title: r.title,
    dueAt: r.due_at,
    isOverdue: r.due_at ? new Date(r.due_at) < new Date(now) : false,
    studentName: r.admission_id ? studentMap.get(r.admission_id) ?? null : null,
    status: r.message_status ?? 'pending',
  }))
}

// ------------------------------------------------------------
// Context formatting
// ------------------------------------------------------------

function pct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/A'
  return `${value.toFixed(1)}%`
}

/**
 * Build a compact, human-readable context string from retrieved data.
 * Only domains that have data are included — null domains are skipped.
 */
export function formatContext(data: CopilotData, domains: CopilotDomain[]): string {
  const sections: string[] = ['INSTITUTE DATA (account-scoped, read-only)']
  if (domains.length > 0) {
    sections.push(`Domains requested: ${[...domains].join(', ')}`)
  }

  if (data.overview) {
    const o = data.overview
    sections.push('', '--- INSTITUTE OVERVIEW ---')
    sections.push(`Active students: ${o.students.active} | New (${o.period.label}): ${o.students.newInRange} | Cancelled: ${o.students.cancelled}`)
    sections.push(`Attendance (${o.period.label}): ${pct(o.attendance.percentage)} (${o.attendance.present} present, ${o.attendance.late} late, ${o.attendance.absent} absent)`)
    sections.push(`Fees: Expected ₹${formatCompactNumber(o.fees.expectedTotal)} | Collected ₹${formatCompactNumber(o.fees.collectedInRange)} (period) | Outstanding ₹${o.fees.outstanding} | Collection rate ${pct(o.fees.collectionRate)}`)
    sections.push(`Follow-ups: ${o.followUps.pending} pending | ${o.followUps.overdue} overdue | ${o.followUps.failedSends} failed sends`)
    sections.push(`Exams (${o.period.label}): ${o.exams.conducted} conducted | ${o.exams.resultsRecorded} results | Avg ${pct(o.exams.averagePercentage)}`)

    if (o.attention.length > 0) {
      sections.push('', 'Attention issues:')
      for (const issue of o.attention) {
        sections.push(`  [${issue.severity.toUpperCase()}] ${issue.title} — ${issue.description} (${issue.count})`)
      }
    }
    if (o.attentionStudents.length > 0) {
      sections.push('', 'Students needing attention:')
      for (const s of o.attentionStudents) {
        sections.push(`  - ${s.studentName ?? 'Unnamed'} (${s.batchName ?? 'no batch'}): ${s.issue}`)
      }
    }
    if (o.fees.outstandingStudents.length > 0) {
      sections.push('', 'Top outstanding students:')
      for (const s of o.fees.outstandingStudents) {
        sections.push(`  - ${s.studentName ?? 'Unnamed'}: ₹${s.outstanding} (${s.paymentStatus})`)
      }
    }
    if (o.exams.recent.length > 0) {
      sections.push('', 'Recent exams:')
      for (const e of o.exams.recent) {
        sections.push(`  - ${e.name} (${e.examDate}) — ${e.status}`)
      }
    }
    if (o.activity.length > 0) {
      sections.push('', 'Recent activity:')
      for (const a of o.activity) {
        sections.push(`  - ${a.text} (${a.kind})`)
      }
    }
  }

  if (data.batchAttendance && data.batchAttendance.length > 0) {
    sections.push('', '--- BATCH ATTENDANCE ---')
    for (const b of data.batchAttendance) {
      sections.push(`  ${b.batchName}: ${pct(b.percentage)} (${b.present + b.late} attended, ${b.absent} absent)`)
    }
  }

  if (data.outstandingStudents && data.outstandingStudents.length > 0) {
    sections.push('', '--- OUTSTANDING STUDENTS (top ' + data.outstandingStudents.length + ') ---')
    for (const s of data.outstandingStudents) {
      sections.push(`  ${s.studentName ?? 'Unnamed'} (${s.batchName ?? 'no batch'}): ₹${s.outstanding} — ${s.paymentStatus}`)
    }
  }

  if (data.latestExamResults && data.latestExamResults.length > 0) {
    sections.push('', `--- LATEST EXAM: ${data.latestExamName ?? 'Unknown'} ---`)
    const sorted = [...data.latestExamResults].sort((a, b) => b.percentage - a.percentage)
    for (const r of sorted) {
      const note = r.absent ? ' (ABSENT)' : ''
      sections.push(`  ${r.studentName ?? 'Unnamed'} (${r.batchName ?? 'no batch'}): ${r.percentage}%${note}`)
    }
  }

  if (data.pendingFollowUps && data.pendingFollowUps.length > 0) {
    sections.push('', '--- PENDING FOLLOW-UPS ---')
    for (const f of data.pendingFollowUps) {
      const flag = f.isOverdue ? ' ⚠ OVERDUE' : ''
      const student = f.studentName ? ` — ${f.studentName}` : ''
      const due = f.dueAt ? new Date(f.dueAt).toISOString().slice(0, 10) : 'no deadline'
      sections.push(`  ${f.title}${student} (due: ${due})${flag} [${f.status}]`)
    }
  }

  // Phase 14: today's schedule — compact per-class lines the model can
  // cite. Only emitted when the schedule domain was requested and data
  // exists; a null/empty list is simply skipped.
  if (data.todaySchedule && data.todaySchedule.length > 0) {
    sections.push('', "--- TODAY'S CLASSES ---")
    for (const c of data.todaySchedule) {
      const batch = c.batch?.name ?? 'no batch'
      const topic = [c.subject, c.topic].filter(Boolean).join(' · ')
      const desc = topic ? `${batch} — ${topic}` : batch
      sections.push(`  ${c.start_time}–${c.end_time}  ${desc} [${c.status}]`)
    }
  }

    sections.push('', '--- END OF DATA ---', '')
  return sections.join('\n')
}

// ------------------------------------------------------------
// Orchestration
// ------------------------------------------------------------

/**
 * Run the Institute Copilot for one question.
 *
 * 1. Validate input.  2. Load AI config.  3. Classify intent.
 * 4. Retrieve account-scoped data.  5. Format context.
 * 6. Call provider.  7. Parse + validate response.
 */
export async function runCopilot(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  question: string,
): Promise<CopilotResponse> {
  const { message, error } = validateMessage(question)
  if (!message || error) {
    throw new CopilotError(error ?? 'invalid question', {
      code: 'invalid_input',
      status: 400,
    })
  }

  const config = await loadAiConfig(db, accountId).catch((err: unknown) => {
    console.error('[copilot] loadAiConfig error:', err)
    throw new CopilotError(
      'Stored API key could not be decrypted.',
      { code: 'key_decrypt_failed', status: 400 },
    )
  })

  if (!config) {
    throw new CopilotError(
      'AI assistant is not configured. Enable it in Settings → AI Assistant, then add your provider key on the /agents page.',
      { code: 'ai_not_configured', status: 400 },
    )
  }

  const domains = classifyIntent(message)
  const data = await retrieveCopilotData(db, accountId, domains)
  const context = formatContext(data, domains)

  const userMessage: ChatMessage = {
    role: 'user',
    content: `${JSON_FORMAT_INSTRUCTION}\n\nQuestion: ${message}\n\n${context}`,
  }

  let raw: string
  try {
    const { text } = await generateReply({
      config,
      systemPrompt: COPILOT_SYSTEM_PROMPT,
      messages: [userMessage],
      maxOutputTokens: COPILOT_MAX_OUTPUT_TOKENS,
    })
    raw = text
  } catch (err) {
    if (err instanceof AiError) {
      throw new CopilotError(err.message, { code: err.code, status: err.status })
    }
    throw err
  }

  return parseCopilotResponse(raw, domains)
}
