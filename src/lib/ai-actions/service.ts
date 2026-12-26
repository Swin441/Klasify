// ============================================================
// AI Actions — service layer (Phase 13).
//
// AUTHORITATIVE WORKFLOW:
//
//   1. Caller (any account member) POSTs the original natural-language
//      request to /api/ai-actions/plans.
//   2. The service validates the question, picks an action type and
//      domain, loads AUTHORITATIVE account-scoped data, builds a
//      candidate audience, and PERSISTS a plan in 'pending' status.
//      Targets are frozen at draft time but NEVER trusted again — the
//      plan stores admission IDs and re-derives everything at execute
//      time.
//   3. A human reviews the plan in the UI and POSTs to
//      /api/ai-actions/plans/[id]/approve.
//   4. Approval atomically claims the plan (UPDATE ... WHERE
//      status='pending' RETURNING *), re-runs the candidate selection
//      against CURRENT data, and walks the actions through the
//      existing smart-followups + WhatsApp core. Re-running the
//      candidate selection is the safety belt that stops a stale
//      "approve tomorrow" button from sending 200 students messages
//      based on yesterday's attendance.
//
// IDEMPOTENCY:
//
//   * The conditional UPDATE on approval guarantees ONE execution
//     path per plan id; a second click finds zero rows updated and
//     the route returns 409.
//   * Each individual target goes through the EXISTING soft dedupe
//     boundary in smart-followups (one open follow-up per admission
//     with trigger_type='ai_action') and the EXISTING conversation
//     resolution in WhatsApp.
//   * The full per-target outcome is recorded in `ai_action_plans.result`
//     so a partial failure is honest about what succeeded and what
//     did not.
//
// The service NEVER trusts the client for account_id, admission IDs,
// conversation IDs or template IDs — every query is account-scoped and
// re-checked at execute time.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { sendMessageToConversation, SendMessageError } from '@/lib/whatsapp/send-message';
import { resolveStudentConversation } from '@/lib/communications/service';
import { createFollowUpForAdmission } from '@/lib/smart-followups/service';
import { AI_ACTION_TRIGGER_TYPE } from '@/lib/smart-followups/validation';

import { isValidUuid } from '../deals/validation';
import {
  FOLLOW_UP_DESCRIPTION_MAX,
  MAX_TARGETS,
  PLAN_TTL_HOURS,
  REQUEST_MAX_LENGTH,
  detectActionDomain,
  detectActionIntent,
  detectUnsupportedAction,
  isPlanExpired,
  parseAttendanceThreshold,
  parseFeeFloor,
} from './validation';
import {
  buildPlanActions,
  type CandidateStudent,
  type PlannerPools,
} from './planner';
import {
  AiActionError,
  type AiAction,
  type AiActionExecutionResult,
  type AiActionPlanPayload,
  type AiActionPlanRecord,
  type AiActionPlanStatus,
  type AiActionResultItem,
  type SendWhatsAppTemplateAction,
  type TemplateCandidate,
} from './types';

// ------------------------------------------------------------
// Errors — same convention as smart-followups (named + status).
// ------------------------------------------------------------

/** Validation failure on plan creation. */
export class AiActionValidationError extends Error {
  readonly status = 400 as const;
  constructor(message: string) {
    super(message);
    this.name = 'AiActionValidationError';
  }
}

/** Plan id is unknown OR belongs to a different account. */
export class AiActionNotFoundError extends Error {
  readonly status = 404 as const;
  constructor(message: string) {
    super(message);
    this.name = 'AiActionNotFoundError';
  }
}

/** Plan cannot be approved in its current state. */
export class AiActionConflictError extends Error {
  readonly status = 409 as const;
  constructor(message: string) {
    super(message);
    this.name = 'AiActionConflictError';
  }
}

/** Plan is past its 24h TTL. */
export class AiActionExpiredError extends Error {
  readonly status = 410 as const;
  constructor(message: string) {
    super(message);
    this.name = 'AiActionExpiredError';
  }
}

function throwDbError(what: string): never {
  throw new Error(`Failed to ${what}`);
}

// ------------------------------------------------------------
// DTOs — internal-only shapes, the wire types live in ./types.
// ------------------------------------------------------------

/** Input to createActionPlan() — the body of POST /api/ai-actions/plans. */
export interface CreateActionPlanInput {
  /** Original natural-language request (truncated at REQUEST_MAX_LENGTH). */
  requestText: string;
}

export interface CreateActionPlanResult {
  plan: AiActionPlanRecord;
}

export interface GetActionPlanResult {
  plan: AiActionPlanRecord;
}

export interface ApproveAndExecuteResult {
  plan: AiActionPlanRecord;
}

// ------------------------------------------------------------
// Persistence row — the ai_action_plans schema as TypeScript.
// ------------------------------------------------------------

interface PlanRow {
  id: string;
  account_id: string;
  created_by: string;
  status: AiActionPlanStatus;
  request_text: string;
  plan: AiActionPlanPayload;
  result: AiActionExecutionResult | null;
  error_message: string | null;
  created_at: string;
  approved_at: string | null;
  approved_by: string | null;
  executed_at: string | null;
  cancelled_at: string | null;
  expires_at: string;
}

function readRow(value: unknown): PlanRow {
  return value as PlanRow;
}

function toRecord(row: PlanRow, now: Date = new Date()): AiActionPlanRecord {
  return {
    id: row.id,
    status: row.status,
    requestText: row.request_text,
    payload: row.plan,
    result: row.result,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    approvedAt: row.approved_at,
    executedAt: row.executed_at,
    cancelledAt: row.cancelled_at,
    expiresAt: row.expires_at,
    isExpired: isPlanExpired(row.expires_at, now),
  };
}

// ------------------------------------------------------------
// Authoritative data loaders — every query is account-scoped.
// ------------------------------------------------------------

/** Active admissions for the account (status='admitted'). */
async function loadActiveAdmissions(
  db: SupabaseClient,
  accountId: string,
): Promise<
  Array<{
    id: string;
    status: string;
    total_fee: number;
    amount_paid: number;
    payment_status: string;
    contact_name: string | null;
    batch_name: string | null;
  }>
> {
  const { data, error } = await db
    .from('admissions')
    .select(
      'id, status, total_fee, amount_paid, payment_status, ' +
        'contact:contacts(name), batch:batches(name)',
    )
    .eq('account_id', accountId)
    .eq('status', 'admitted');
  if (error) throwDbError('load admissions');
  return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((row) => {
    const contact = row['contact'] as { name?: string | null } | null;
    const batch = row['batch'] as { name?: string | null } | null;
    return {
      id: String(row['id'] ?? ''),
      status: String(row['status'] ?? ''),
      total_fee: Number(row['total_fee'] ?? 0) || 0,
      amount_paid: Number(row['amount_paid'] ?? 0) || 0,
      payment_status: String(row['payment_status'] ?? ''),
      contact_name: contact?.name ?? null,
      batch_name: batch?.name ?? null,
    };
  });
}

/** All attendance sessions for the account in the last 30 days. */
async function loadAttendanceWindows(
  db: SupabaseClient,
  accountId: string,
  now: Date,
): Promise<{
  sessionIds: string[];
  sessionBatch: Map<string, string>;
  batchName: Map<string, string>;
}> {
  const endKey = now.toISOString().slice(0, 10);
  const start = new Date(now);
  start.setUTCDate(now.getUTCDate() - 30);
  const startKey = start.toISOString().slice(0, 10);

  const { data: sessions, error } = await db
    .from('attendance_sessions')
    .select('id, batch_id, batches!inner(name)')
    .eq('account_id', accountId)
    .gte('attendance_date', startKey)
    .lte('attendance_date', endKey);

  if (error || !sessions || sessions.length === 0) {
    return { sessionIds: [], sessionBatch: new Map(), batchName: new Map() };
  }

  const sessionBatch = new Map<string, string>();
  const batchName = new Map<string, string>();
  const sessionIds: string[] = [];
  for (const s of sessions as Array<Record<string, unknown>>) {
    const id = String(s['id'] ?? '');
    const batchId = (s['batch_id'] as string | null) ?? null;
    if (!id || !batchId) continue;
    sessionIds.push(id);
    sessionBatch.set(id, batchId);
    const batches = s['batches'] as { name?: string | null } | null;
    if (batches?.name) batchName.set(batchId, batches.name);
  }
  return { sessionIds, sessionBatch, batchName };
}

interface AdmissionAttendance {
  total: number;
  attended: number;
  present: number;
  late: number;
  absent: number;
}

/** Per-admission attendance aggregates — present + late counts as attended. */
async function loadAdmissionAttendance(
  db: SupabaseClient,
  accountId: string,
  sessionIds: string[],
): Promise<Map<string, AdmissionAttendance>> {
  const out = new Map<string, AdmissionAttendance>();
  if (sessionIds.length === 0) return out;
  const { data: records, error } = await db
    .from('attendance_records')
    .select('session_id, admission_id, status')
    .eq('account_id', accountId)
    .in('session_id', sessionIds);
  if (error || !records) return out;
  for (const r of records as Array<Record<string, unknown>>) {
    const admissionId = String(r['admission_id'] ?? '');
    if (!admissionId) continue;
    const status = String(r['status'] ?? '');
    const agg = out.get(admissionId) ?? {
      total: 0,
      attended: 0,
      present: 0,
      late: 0,
      absent: 0,
    };
    agg.total += 1;
    if (status === 'present') {
      agg.present += 1;
      agg.attended += 1;
    } else if (status === 'late') {
      agg.late += 1;
      agg.attended += 1;
    } else {
      agg.absent += 1;
    }
    out.set(admissionId, agg);
  }
  return out;
}

function attendanceMetric(agg: AdmissionAttendance): string {
  const pct = agg.total > 0 ? Math.round((agg.attended / agg.total) * 100) : 0;
  return `${pct}% attendance (${agg.attended}/${agg.total})`;
}

function feeMetric(outstanding: number): string {
  return `₹${Math.round(outstanding).toLocaleString('en-IN')} outstanding`;
}

/** Build PlannerPools for one question, fully account-scoped. */
async function buildPools(
  db: SupabaseClient,
  accountId: string,
  question: string,
  now: Date,
): Promise<{ pools: PlannerPools; threshold: number | null }> {
  const domain = detectActionDomain(question);

  if (domain === 'attendance') {
    const threshold = parseAttendanceThreshold(question) ?? 75;
    const admissions = await loadActiveAdmissions(db, accountId);
    const { sessionIds } = await loadAttendanceWindows(db, accountId, now);
    const attendance = await loadAdmissionAttendance(db, accountId, sessionIds);

    const candidates: CandidateStudent[] = [];
    for (const a of admissions) {
      const agg = attendance.get(a.id);
      const effective: AdmissionAttendance = agg ?? {
        total: 0,
        attended: 0,
        present: 0,
        late: 0,
        absent: 0,
      };
      const pct = effective.total > 0 ? (effective.attended / effective.total) * 100 : 0;
      if (pct < threshold) {
        candidates.push({
          admissionId: a.id,
          studentName: a.contact_name,
          batchName: a.batch_name,
          metric: attendanceMetric(effective),
        });
      }
    }
    return {
      pools: { domain, attendanceCandidates: candidates, feeCandidates: [] },
      threshold,
    };
  }

  if (domain === 'fees') {
    const floor = parseFeeFloor(question) ?? 0;
    const admissions = await loadActiveAdmissions(db, accountId);
    const candidates: CandidateStudent[] = [];
    for (const a of admissions) {
      const outstanding = Math.max(a.total_fee - a.amount_paid, 0);
      if (outstanding <= 0) continue;
      if (floor > 0 && outstanding < floor) continue;
      candidates.push({
        admissionId: a.id,
        studentName: a.contact_name,
        batchName: a.batch_name,
        metric: feeMetric(outstanding),
      });
    }
    return {
      pools: { domain, attendanceCandidates: [], feeCandidates: candidates },
      threshold: floor,
    };
  }

  return {
    pools: { domain: null, attendanceCandidates: [], feeCandidates: [] },
    threshold: null,
  };
}

/** Approved templates for the WhatsApp action — the only kind Meta
 *  will let us send. Account-scoped; "the model never names a
 *  template" (see types.ts). */
async function loadApprovedTemplates(
  db: SupabaseClient,
  accountId: string,
): Promise<TemplateCandidate[]> {
  const { data, error } = await db
    .from('message_templates')
    .select('id, name, language')
    .eq('account_id', accountId)
    .eq('status', 'APPROVED')
    .order('name', { ascending: true });
  if (error) throwDbError('load approved templates');
  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    id: String(row['id'] ?? ''),
    name: String(row['name'] ?? ''),
    language: String(row['language'] ?? 'en_US'),
  }));
}

// ------------------------------------------------------------
// createActionPlan — draft a plan from a request
// ------------------------------------------------------------

/**
 * Validate + persist a draft AI action plan.
 *
 * Throws `AiActionValidationError` (400) for any client input problem,
 * and a regular `Error` for unexpected DB failures. The plan is
 * stored in `pending` state and a `pending` row NEVER executes — the
 * caller must follow up with approveAndExecuteActionPlan().
 */
export async function createActionPlan(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  input: CreateActionPlanInput,
  now: Date = new Date(),
): Promise<CreateActionPlanResult> {
  const raw = (input.requestText ?? '').trim();
  if (raw === '') {
    throw new AiActionValidationError('Request text is required');
  }
  if (raw.length > REQUEST_MAX_LENGTH) {
    throw new AiActionValidationError(
      `Request text must be at most ${REQUEST_MAX_LENGTH} characters`,
    );
  }

  const unsupported = detectUnsupportedAction(raw);
  if (unsupported) {
    throw new AiActionValidationError(unsupported);
  }

  const intent = detectActionIntent(raw);
  if (!intent.actionable || !intent.actionType) {
    throw new AiActionValidationError(
      'Request is not an actionable operation. Ask an informational question or pick a supported action like "send a reminder" or "create a follow-up".',
    );
  }

  const { pools, threshold } = await buildPools(db, accountId, raw, now);
  const reason = describeReason(pools.domain, threshold);

  const draft = buildPlanActions({
    actionType: intent.actionType,
    pools,
    reason,
    now,
  });

  if (draft === null) {
    throw new AiActionValidationError(
      'No students match the criteria. Refine the request.',
    );
  }
  if (draft.kind === 'exceeded') {
    throw new AiActionValidationError(
      `Too many students match (${draft.matchCount}). Narrow the criteria — the cap is ${draft.maxTargets}.`,
    );
  }

  // Surface approved WhatsApp templates so the reviewer can pick one.
  // The model never names a template; this list is what the human sees.
  const actions: AiAction[] = await Promise.all(
    draft.actions.map(async (a) => {
      if (a.type !== 'send_whatsapp_template') return a;
      return attachTemplateCandidates(db, accountId, a);
    }),
  );

  const payload: AiActionPlanPayload = { actions };
  const expiresAt = new Date(
    now.getTime() + PLAN_TTL_HOURS * 3_600_000,
  ).toISOString();

  const { data, error } = await db
    .from('ai_action_plans')
    .insert({
      account_id: accountId,
      created_by: userId,
      status: 'pending',
      request_text: raw,
      plan: payload,
      expires_at: expiresAt,
    })
    .select('*')
    .single();
  if (error) throwDbError('create the action plan');

  return { plan: toRecord(readRow(data), now) };
}

function describeReason(
  domain: 'fees' | 'attendance' | null,
  threshold: number | null,
): string {
  if (domain === 'attendance' && threshold !== null) {
    return `Students with attendance below ${threshold}%`;
  }
  if (domain === 'fees' && threshold !== null && threshold > 0) {
    return `Students with outstanding fees above ₹${threshold.toLocaleString('en-IN')}`;
  }
  if (domain === 'fees') {
    return 'Students with outstanding fees';
  }
  if (domain === 'attendance') {
    return 'Students with low attendance';
  }
  return 'Selected students';
}

async function attachTemplateCandidates(
  db: SupabaseClient,
  accountId: string,
  action: SendWhatsAppTemplateAction,
): Promise<SendWhatsAppTemplateAction> {
  const candidates = await loadApprovedTemplates(db, accountId);
  if (candidates.length === 0) {
    throw new AiActionValidationError(
      'No approved WhatsApp templates available. Add an approved template in WhatsApp settings before drafting a WhatsApp action.',
    );
  }
  return { ...action, templateCandidates: candidates };
}

// ------------------------------------------------------------
// getActionPlan — read a single plan (account-scoped).
// ------------------------------------------------------------

/** Fetch a plan by id, scoped to the caller's account. Foreign or
 *  unknown ids surface as a uniform 404 — exactly like every other
 *  module in the repo. */
export async function getActionPlan(
  db: SupabaseClient,
  accountId: string,
  planId: string,
  now: Date = new Date(),
): Promise<GetActionPlanResult> {
  if (!isValidUuid(planId)) {
    throw new AiActionNotFoundError('Action plan not found');
  }
  const { data, error } = await db
    .from('ai_action_plans')
    .select('*')
    .eq('account_id', accountId)
    .eq('id', planId)
    .maybeSingle();
  if (error) throwDbError('load the action plan');
  if (!data) {
    throw new AiActionNotFoundError('Action plan not found');
  }
  return { plan: toRecord(readRow(data), now) };
}

// ------------------------------------------------------------
// approveAndExecuteActionPlan — the safety-critical path.
// ------------------------------------------------------------

/**
 * Approve a plan and execute it through the existing infrastructure.
 *
 * Steps:
 *   1. Atomic claim — UPDATE ... SET status='approved', WHERE id = ...
 *      AND status = 'pending' RETURNING *. A double click, a retry,
 *      or a refresh finds zero rows and returns 409.
 *   2. Re-validate expiry against the SERVER clock.
 *   3. Re-resolve candidate targets from CURRENT account data.
 *   4. Walk every target through the matching executor:
 *        - send_whatsapp_template  → sendMessageToConversation()
 *        - create_follow_up         → createFollowUpForAdmission()
 *      Failures are recorded per-target; one bad row never aborts
 *      the run.
 *   5. Mark the plan completed | partially_completed | failed and
 *      record the per-target result JSON.
 */
export async function approveAndExecuteActionPlan(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  planId: string,
  options: { templateId?: string | null } = {},
  now: Date = new Date(),
): Promise<ApproveAndExecuteResult> {
  if (!isValidUuid(planId)) {
    throw new AiActionNotFoundError('Action plan not found');
  }

  // 1. Atomic claim: only the FIRST caller moves pending -> approved.
  const claimAt = new Date(now.getTime() + 1).toISOString();
  const { data: claimed, error: claimErr } = await db
    .from('ai_action_plans')
    .update({
      status: 'approved',
      approved_at: claimAt,
      approved_by: userId,
    })
    .eq('account_id', accountId)
    .eq('id', planId)
    .eq('status', 'pending')
    .select('*')
    .maybeSingle();
  if (claimErr) throwDbError('claim the action plan');
  if (!claimed) {
    // Either foreign or no longer pending. Reload to give a precise
    // reason — and a uniform 404 if the plan simply does not exist.
    const { data: existing, error: loadErr } = await db
      .from('ai_action_plans')
      .select('*')
      .eq('account_id', accountId)
      .eq('id', planId)
      .maybeSingle();
    if (loadErr) throwDbError('load the action plan');
    if (!existing) {
      throw new AiActionNotFoundError('Action plan not found');
    }
    const status = String((existing as PlanRow).status) as AiActionPlanStatus;
    if (status === 'cancelled') {
      throw new AiActionConflictError('This action plan was cancelled.');
    }
    if (status === 'expired') {
      throw new AiActionExpiredError('This action plan has expired.');
    }
    if (
      status === 'approved' ||
      status === 'executing' ||
      status === 'completed' ||
      status === 'partially_completed' ||
      status === 'failed'
    ) {
      throw new AiActionConflictError(
        'This action plan has already been processed.',
      );
    }
    throw new AiActionConflictError(
      'This action plan is not in a state that can be approved.',
    );
  }

  const planRow = readRow(claimed);

  // 2. Expiry check on the server clock. A pending row that
  //    somehow slipped past the 24h cap (e.g. clock drift) cannot
  //    execute.
  if (isPlanExpired(planRow.expires_at, now)) {
    await finalisePlan(db, accountId, planRow.id, {
      status: 'expired',
      error_message: 'Plan expired before approval',
    });
    throw new AiActionExpiredError('This action plan has expired.');
  }

  // Transition to executing.
  const executingAt = new Date(now.getTime() + 2).toISOString();
  await db
    .from('ai_action_plans')
    .update({
      status: 'executing',
      executed_at: executingAt,
    })
    .eq('account_id', accountId)
    .eq('id', planRow.id)
    .eq('status', 'approved');

  // 3. Re-resolve targets from authoritative CURRENT data.
  const { pools } = await buildPools(db, accountId, planRow.request_text, now);
  const liveAdmissionIds = new Set<string>();
  if (pools.domain === 'attendance') {
    for (const c of pools.attendanceCandidates) liveAdmissionIds.add(c.admissionId);
  } else if (pools.domain === 'fees') {
    for (const c of pools.feeCandidates) liveAdmissionIds.add(c.admissionId);
  }

  const persistedActions = planRow.plan?.actions ?? [];
  if (persistedActions.length === 0) {
    await finalisePlan(db, accountId, planRow.id, {
      status: 'failed',
      error_message: 'Plan has no actions',
    });
    throw new AiActionValidationError('Plan has no actions');
  }

  const result: AiActionExecutionResult = {
    total: 0,
    succeeded: 0,
    failed: 0,
    items: [],
  };
  let anySucceeded = false;
  let anyFailed = false;

  for (const action of persistedActions) {
    const liveTargets = action.targets
      .filter((t) => liveAdmissionIds.has(t.admissionId))
      .slice(0, MAX_TARGETS);
    result.total += liveTargets.length;

    if (action.type === 'create_follow_up') {
      for (const target of liveTargets) {
        const item = await runFollowUpAction(
          db,
          accountId,
          userId,
          planRow.id,
          action,
          target,
        );
        result.items.push(item);
        if (item.ok) anySucceeded = true;
        else anyFailed = true;
      }
    } else if (action.type === 'send_whatsapp_template') {
      const template = await pickTemplate(db, accountId, options.templateId, action);
      if (!template.ok) {
        for (const target of liveTargets) {
          result.items.push({
            admissionId: target.admissionId,
            studentName: target.studentName,
            ok: false,
            referenceId: null,
            errorMessage: template.reason,
          });
          anyFailed = true;
        }
      } else {
        for (const target of liveTargets) {
          const item = await runWhatsAppAction(
            db,
            accountId,
            userId,
            planRow.id,
            template.id,
            template.name,
            template.language,
            target,
          );
          result.items.push(item);
          if (item.ok) anySucceeded = true;
          else anyFailed = true;
        }
      }
    }
  }

  result.succeeded = result.items.filter((i) => i.ok).length;
  result.failed = result.items.length - result.succeeded;

  let finalStatus: AiActionPlanStatus;
  if (result.total === 0) {
    finalStatus = 'completed';
  } else if (anySucceeded && anyFailed) {
    finalStatus = 'partially_completed';
  } else if (anySucceeded) {
    finalStatus = 'completed';
  } else {
    finalStatus = 'failed';
  }

  await finalisePlan(db, accountId, planRow.id, {
    status: finalStatus,
    result,
  });

  // Reload the final row so the route can return authoritative state.
  const { data: finalRow, error: reloadErr } = await db
    .from('ai_action_plans')
    .select('*')
    .eq('account_id', accountId)
    .eq('id', planRow.id)
    .maybeSingle();
  if (reloadErr || !finalRow) {
    throwDbError('reload the action plan');
  }
  return { plan: toRecord(readRow(finalRow), now) };
}

interface TemplatePick {
  ok: boolean;
  id: string;
  name: string;
  language: string;
  reason: string;
}

/** Resolve the WhatsApp template to use for this run. The client
 *  may submit a `templateId` (must be one of the persisted
 *  candidates, account-owned and APPROVED). If no templateId is
 *  supplied we fall back to the first approved template for the
 *  account. */
async function pickTemplate(
  db: SupabaseClient,
  accountId: string,
  requestedId: string | null | undefined,
  action: SendWhatsAppTemplateAction,
): Promise<TemplatePick> {
  const candidates = await loadApprovedTemplates(db, accountId);
  if (candidates.length === 0) {
    return {
      ok: false,
      id: '',
      name: '',
      language: '',
      reason: 'No approved WhatsApp templates available',
    };
  }
  if (requestedId) {
    const found = candidates.find((c) => c.id === requestedId);
    if (!found) {
      return {
        ok: false,
        id: '',
        name: '',
        language: '',
        reason: 'Selected WhatsApp template is not approved for this account',
      };
    }
    return { ok: true, id: found.id, name: found.name, language: found.language, reason: '' };
  }
  if (action.templateId) {
    const found = candidates.find((c) => c.id === action.templateId);
    if (found) {
      return { ok: true, id: found.id, name: found.name, language: found.language, reason: '' };
    }
  }
  const fallback = candidates[0];
  return { ok: true, id: fallback.id, name: fallback.name, language: fallback.language, reason: '' };
}

async function runFollowUpAction(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  planId: string,
  action: AiAction & { type: 'create_follow_up' },
  target: { admissionId: string; studentName: string | null },
): Promise<AiActionResultItem> {
  try {
    const title = buildFollowUpTitle(action, target);
    const description = (action.reason ?? '').slice(0, FOLLOW_UP_DESCRIPTION_MAX);
    const outcome = await createFollowUpForAdmission(db, accountId, userId, {
      admissionId: target.admissionId,
      title,
      description,
      dueAt: action.proposedDueAt ?? null,
      context: { plan_id: planId, source: AI_ACTION_TRIGGER_TYPE },
    });
    return {
      admissionId: target.admissionId,
      studentName: target.studentName,
      ok: true,
      referenceId: outcome.followUpId,
      errorMessage: null,
    };
  } catch (err) {
    return {
      admissionId: target.admissionId,
      studentName: target.studentName,
      ok: false,
      referenceId: null,
      errorMessage: err instanceof Error ? err.message : 'Failed to create follow-up',
    };
  }
}

function buildFollowUpTitle(
  action: AiAction & { type: 'create_follow_up' },
  target: { studentName: string | null },
): string {
  const who = target.studentName ?? 'student';
  const reason = (action.reason ?? '').replace(/^Create follow-up tasks:\s*/i, '');
  const suffix = reason ? ` — ${reason}` : '';
  return `Follow up with ${who}${suffix}`.slice(0, 200);
}

async function runWhatsAppAction(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  planId: string,
  templateId: string,
  templateName: string,
  templateLanguage: string,
  target: { admissionId: string; studentName: string | null },
): Promise<AiActionResultItem> {
  try {
    const conversationId = await resolveStudentConversation(
      db,
      accountId,
      userId,
      target.admissionId,
    );
    const sent = await sendMessageToConversation(db, accountId, {
      conversationId,
      messageType: 'template',
      contentText: null,
      templateName,
      templateLanguage: templateLanguage || 'en_US',
    });
    return {
      admissionId: target.admissionId,
      studentName: target.studentName,
      ok: true,
      referenceId:
        sent.whatsappMessageId ?? sent.messageId ?? templateId,
      errorMessage: null,
    };
  } catch (err) {
    let message: string;
    if (err instanceof SendMessageError) {
      message = err.message;
    } else if (err instanceof Error) {
      message = err.message;
    } else {
      message = 'WhatsApp send failed';
    }
    console.error(
      `[ai-actions] plan=${planId} admission=${target.admissionId} template=${templateName} send failed:`,
      message,
    );
    return {
      admissionId: target.admissionId,
      studentName: target.studentName,
      ok: false,
      referenceId: null,
      errorMessage: message.slice(0, 1000),
    };
  }
}

interface FinaliseFields {
  status: AiActionPlanStatus;
  result?: AiActionExecutionResult;
  error_message?: string | null;
}

async function finalisePlan(
  db: SupabaseClient,
  accountId: string,
  planId: string,
  fields: FinaliseFields,
): Promise<void> {
  const update: Record<string, unknown> = { status: fields.status };
  if (fields.result !== undefined) update['result'] = fields.result;
  if (fields.error_message !== undefined) {
    update['error_message'] = fields.error_message
      ? fields.error_message.slice(0, 1000)
      : null;
  }
  const { error } = await db
    .from('ai_action_plans')
    .update(update)
    .eq('account_id', accountId)
    .eq('id', planId);
  if (error) {
    console.error('[ai-actions] finalise plan failed:', error.message);
  }
}

// ------------------------------------------------------------
// cancelActionPlan — withdraw a pending plan.
// ------------------------------------------------------------

/**
 * Cancel a `pending` plan. Cancellation is a no-op for plans in any
 * other state (the route surfaces a 409). Foreign or unknown ids
 * are a 404, indistinguishable from a missing plan.
 */
export async function cancelActionPlan(
  db: SupabaseClient,
  accountId: string,
  planId: string,
  now: Date = new Date(),
): Promise<GetActionPlanResult> {
  if (!isValidUuid(planId)) {
    throw new AiActionNotFoundError('Action plan not found');
  }
  const cancelledAt = now.toISOString();
  const { data, error } = await db
    .from('ai_action_plans')
    .update({
      status: 'cancelled',
      cancelled_at: cancelledAt,
    })
    .eq('account_id', accountId)
    .eq('id', planId)
    .eq('status', 'pending')
    .select('*')
    .maybeSingle();
  if (error) throwDbError('cancel the action plan');
  if (!data) {
    const { data: existing, error: loadErr } = await db
      .from('ai_action_plans')
      .select('*')
      .eq('account_id', accountId)
      .eq('id', planId)
      .maybeSingle();
    if (loadErr) throwDbError('load the action plan');
    if (!existing) {
      throw new AiActionNotFoundError('Action plan not found');
    }
    throw new AiActionConflictError('Only pending action plans can be cancelled.');
  }
  return { plan: toRecord(readRow(data), now) };
}

// ------------------------------------------------------------
// listActionPlans — paginated history for the UI side-panel.
// ------------------------------------------------------------

export interface ListActionPlansOptions {
  limit?: number;
}

export async function listActionPlans(
  db: SupabaseClient,
  accountId: string,
  options: ListActionPlansOptions = {},
  now: Date = new Date(),
): Promise<AiActionPlanRecord[]> {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 50);
  const { data, error } = await db
    .from('ai_action_plans')
    .select('*')
    .eq('account_id', accountId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throwDbError('list action plans');
  return ((data ?? []) as Array<Record<string, unknown>>).map((row) =>
    toRecord(readRow(row), now),
  );
}

// Re-export the typed error so route handlers can `instanceof` it.
export { AiActionError };
