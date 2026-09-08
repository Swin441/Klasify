// ============================================================
// Smart follow-ups service — Phase 10.
//
// The server-side automation domain: configuration (automation_rules),
// the staff-visible operational queue (automation_follow_ups) and the
// idempotent execution core (automation_executions).
//
// Mirrors the architecture of src/lib/communications|fees|exams/service.ts:
//
//   - every operation takes an accountId derived from the
//     authenticated server context (never client-supplied),
//   - foreign or unknown resources surface as a plain 404 that leaks
//     nothing about other organisations,
//   - the messaging path reuses the shared WhatsApp send core
//     (`sendMessageToConversation`) through the SAME conversation
//     resolution the student communication hub uses — never Meta
//     directly, never invented message content,
//   - triggers are idempotent at the DATABASE level: every execution
//     claims a UNIQUE (account_id, dedupe_key) history row first; a
//     repeated save of the same event loses that race safely,
//   - on top of that, at most one OPEN (pending) follow-up may exist
//     per (rule, admission) so staff queues never pile up duplicates.
//
// TRIGGER ≠ FOLLOW-UP ≠ WHATSAPP MESSAGE: each stage records its own
// outcome. A failed template send preserves the follow-up and marks
// the failure — it does NOT roll back or delete anything.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { sendMessageToConversation } from '@/lib/whatsapp/send-message';
import {
  resolveStudentConversation,
  resolveStudentName,
} from '@/lib/communications/service';
import { isValidUuid } from '../deals/validation';
import {
  normalizeRulePatch,
  validateFollowUpId,
  validateFollowUpStatusInput,
  validateRuleId,
  usesThreshold,
  RULE_KEYS_LIST,
  AI_ACTION_TRIGGER_TYPE,
  type FollowUpActionStatus,
  type RuleKey,
} from './validation';
import {
  resolveInstallmentReminderTemplateParams,
  type InstallmentReminderContext,
} from './installment-template-params';

/** Local alias so queue code reads consistently with its own domain. */
function isValidQueueUuid(value: unknown): boolean {
  return isValidUuid(value);
}


// ------------------------------------------------------------
// Errors — same convention as attendance/fees/exams services.
// ------------------------------------------------------------

export class SmartFollowUpsValidationError extends Error {
  readonly status = 400 as const;
  constructor(message: string) {
    super(message);
    this.name = 'SmartFollowUpsValidationError';
  }
}

export class SmartFollowUpsNotFoundError extends Error {
  readonly status = 404 as const;
  constructor(message: string) {
    super(message);
    this.name = 'SmartFollowUpsNotFoundError';
  }
}

export class SmartFollowUpsConflictError extends Error {
  readonly status = 409 as const;
  constructor(message: string) {
    super(message);
    this.name = 'SmartFollowUpsConflictError';
  }
}

function throwDbError(what: string): never {
  throw new Error(`Failed to ${what}`);
}

/** True when a Postgres error is a UNIQUE-constraint violation. */
function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  if (!e) return false;
  return (
    e.code === '23505' ||
    /duplicate key|unique constraint/i.test(e.message ?? '')
  );
}


export interface AutomationRuleRow {
  id: string;
  account_id: string;
  rule_key: RuleKey;
  name: string;
  enabled: boolean;
  threshold: number | null;
  template_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface AutomationFollowUpRow {
  id: string;
  account_id: string;
  admission_id: string;
  automation_rule_id: string | null;
  trigger_type: RuleKey;
  title: string;
  description: string | null;
  status: 'pending' | 'completed' | 'dismissed';
  due_at: string | null;
  /** Outcome of the optional WhatsApp send. */
  message_status: 'sent' | 'failed' | null;
  context: Record<string, unknown> | null;
  completed_at: string | null;
  completed_by: string | null;
  created_by: string;
  created_at: string;
}

/** A queue row hydrated with student display context. */
export interface FollowUpQueueEntry extends AutomationFollowUpRow {
  studentName: string | null;
  courseName: string | null;
  batchName: string | null;
  admissionStatus: string | null;
}

/**
 * The MVP automations, in canonical UI order, plus the Phase 2B
 * installment_reminder configuration surface. Every account gets these
 * seeded lazily by ensureDefaultRules() — no backfill migration, no
 * settings page rendering against an empty account. The seeded
 * installment threshold (3) is plain configuration data today; the
 * date-state evaluator that interprets it as "days before due date"
 * is a later Phase 2B step and is not wired to any event yet.
 */
const DEFAULT_RULE_SEED: Array<{
  rule_key: RuleKey;
  name: string;
  threshold?: number;
}> = [
  { rule_key: 'attendance_absent', name: 'Absence follow-up' },
  { rule_key: 'low_attendance', name: 'Low attendance alert', threshold: 75 },
  { rule_key: 'fee_outstanding', name: 'Fee outstanding reminder' },
  { rule_key: 'admission_welcome', name: 'New admission welcome' },
  { rule_key: 'exam_result', name: 'Exam result notification' },
  {
    rule_key: 'installment_reminder',
    name: 'Installment payment reminder',
    threshold: 3,
  },
];

// ------------------------------------------------------------
// Rules — configuration
// ------------------------------------------------------------

async function readAccountRules(
  db: SupabaseClient,
  accountId: string,
): Promise<AutomationRuleRow[]> {
  const { data, error } = await db
    .from('automation_rules')
    .select('*')
    .eq('account_id', accountId)
    .order('created_at', { ascending: true });
  if (error) throwDbError('query automation_rules');
  return ((data ?? []) as unknown) as AutomationRuleRow[];
}

/**
 * Seed any missing default rules for the account (idempotent — the DB
 * UNIQUE(account_id, rule_key) constraint is the race boundary) and
 * return the full canonical-ordered rule set.
 */
export async function ensureDefaultRules(
  db: SupabaseClient,
  accountId: string,
): Promise<AutomationRuleRow[]> {
  const existing = await readAccountRules(db, accountId);
  const present = new Set(existing.map((rule) => rule.rule_key));
  const missing = DEFAULT_RULE_SEED.filter(
    (seed) => !present.has(seed.rule_key),
  );
  if (missing.length > 0) {
    const { error } = await db
      .from('automation_rules')
      .upsert(
        missing.map((seed) => ({
          account_id: accountId,
          rule_key: seed.rule_key,
          name: seed.name,
          enabled: true,
          ...(seed.threshold !== undefined
            ? { threshold: seed.threshold }
            : {}),
        })),
        // A concurrent seeder winning the race is fine — re-read below.
        { onConflict: 'account_id,rule_key', ignoreDuplicates: true },
      );
    if (error && !isUniqueViolation(error)) {
      throwDbError('seed the default automation rules');
    }
    return readAccountRules(db, accountId);
  }
  return existing;
}

/**
 * All rules for the account in canonical trigger order (defaults are
 * seeded first so the settings page always has five cards to render).
 */
export async function listAutomationRules(
  db: SupabaseClient,
  accountId: string,
): Promise<AutomationRuleRow[]> {
  const rules = await ensureDefaultRules(db, accountId);
  const order = new Map(RULE_KEYS_LIST.map((key, index) => [key, index]));
  return [...rules].sort(
    (a, b) => (order.get(a.rule_key) ?? 99) - (order.get(b.rule_key) ?? 99),
  );
}

/** Point lookup scoped to the account; foreign/unknown ids are a 404. */
export async function getAutomationRuleOrThrow(
  db: SupabaseClient,
  accountId: string,
  id: string,
): Promise<AutomationRuleRow> {
  const invalid = validateRuleId(id);
  if (invalid) throw new SmartFollowUpsValidationError(invalid);

  const { data, error } = await db
    .from('automation_rules')
    .select('*')
    .eq('account_id', accountId)
    .eq('id', id)
    .maybeSingle();
  if (error) throwDbError('load the automation rule');
  if (!data) {
    throw new SmartFollowUpsNotFoundError('Automation rule not found');
  }
  return data as AutomationRuleRow;
}

/**
 * Update one rule's configuration. Enforced beyond shape validation:
 *   - the rule must belong to the caller's account (404 otherwise),
 *   - `threshold` only applies to rules that support it
 *     (low_attendance percentage floor, installment_reminder
 *     days-before-due),
 *   - a configured template must exist inside the SAME account
 *     (message_templates are RLS-scoped, but we check explicitly so
 *     the client gets a clean 404 instead of an FK failure).
 */
export async function updateAutomationRule(
  db: SupabaseClient,
  accountId: string,
  id: string,
  body: unknown,
): Promise<AutomationRuleRow> {
  const invalid = validateRuleId(id);
  if (invalid) throw new SmartFollowUpsValidationError(invalid);

  const { error: patchError, patch } = normalizeRulePatch(body);
  if (patchError) throw new SmartFollowUpsValidationError(patchError);

  const rule = await getAutomationRuleOrThrow(db, accountId, id);

  if (patch.threshold !== undefined && patch.threshold !== null) {
    // normalizeRulePatch already range-checked; the per-rule gate is here.
    if (!usesThreshold(rule.rule_key)) {
      throw new SmartFollowUpsValidationError(
        'threshold is not configurable for this rule',
      );
    }
  }

  if (patch.template_id != null) {
    const { data: template, error: templateErr } = await db
      .from('message_templates')
      .select('id')
      .eq('id', patch.template_id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (templateErr) throwDbError('verify the WhatsApp template');
    if (!template) {
      throw new SmartFollowUpsNotFoundError('WhatsApp template not found');
    }
  }

  const payload: Record<string, unknown> = {};
  if (patch.enabled !== undefined) payload['enabled'] = patch.enabled;
  if (patch.name !== undefined) payload['name'] = patch.name;
  if (patch.threshold !== undefined) payload['threshold'] = patch.threshold;
  if (patch.template_id !== undefined) {
    payload['template_id'] = patch.template_id;
  }

  if (Object.keys(payload).length === 0) {
    return rule; // nothing to change — current state is authoritative
  }

  const { data, error } = await db
    .from('automation_rules')
    .update(payload)
    .eq('account_id', accountId)
    .eq('id', id)
    .select('*')
    .single();
  if (error) throwDbError('update the automation rule');
  return data as AutomationRuleRow;
}

// ------------------------------------------------------------
// Follow-ups — the staff queue
// ------------------------------------------------------------

export interface ListFollowUpsOptions {
  /** Defaults to 'all'. */
  status?: 'pending' | 'completed' | 'dismissed' | 'all';
  admissionId?: string;
  /** Clamped to 1..200; defaults to 100. */
  limit?: number;
}

const QUEUE_SELECT_LIMIT_MAX = 200;

function normalizeQueueLimit(limit: unknown): number {
  const parsed = Number(limit);
  if (!Number.isFinite(parsed) || parsed < 1) return 100;
  return Math.min(Math.floor(parsed), QUEUE_SELECT_LIMIT_MAX);
}

/**
 * Hydrate queue rows with student display context using explicit IN
 * queries (no relationship embeds — same robustness choice as the
 * exams service, which keeps PostgREST relationship inference out of
 * the critical path). Names degrade to null when a related row was
 * deleted; the follow-up itself remains readable.
 */
async function hydrateQueueEntries(
  db: SupabaseClient,
  accountId: string,
  rows: AutomationFollowUpRow[],
): Promise<FollowUpQueueEntry[]> {
  const admissionIds = [...new Set(rows.map((row) => row.admission_id))];
  if (admissionIds.length === 0) return [];

  const { data: admissions, error: admErr } = await db
    .from('admissions')
    .select('id, status, contact_id, batch_id, course_id')
    .eq('account_id', accountId)
    .in('id', admissionIds);
  if (admErr) throwDbError('load the admissions for the queue');

  const admissionById = new Map(
    ((admissions ?? []) as unknown as Array<Record<string, unknown>>).map(
      (a) => [String(a['id']), a],
    ),
  );

  // One query each for the three display names.
  const contactIds = [
    ...new Set(
      [...admissionById.values()]
        .map((a) => (a['contact_id'] == null ? null : String(a['contact_id'])))
        .filter((id): id is string => id !== null),
    ),
  ];
  const contactNames = new Map<string, string>();
  if (contactIds.length > 0) {
    const { data: contacts, error } = await db
      .from('contacts')
      .select('id, name')
      .eq('account_id', accountId)
      .in('id', contactIds);
    if (!error) {
      for (const c of ((contacts ?? []) as unknown as Array<Record<string, unknown>>)) {
        contactNames.set(String(c['id']), c['name'] == null ? '' : String(c['name']));
      }
    }
  }

  const batchIds = [
    ...new Set(
      [...admissionById.values()]
        .map((a) => (a['batch_id'] == null ? null : String(a['batch_id'])))
        .filter((id): id is string => id !== null),
    ),
  ];
  const batchNames = new Map<string, string>();
  if (batchIds.length > 0) {
    const { data: batches, error } = await db
      .from('batches')
      .select('id, name')
      .eq('account_id', accountId)
      .in('id', batchIds);
    if (!error) {
      for (const b of ((batches ?? []) as unknown as Array<Record<string, unknown>>)) {
        batchNames.set(String(b['id']), String(b['name'] ?? ''));
      }
    }
  }

  const courseIds = [
    ...new Set(
      [...admissionById.values()]
        .map((a) => (a['course_id'] == null ? null : String(a['course_id'])))
        .filter((id): id is string => id !== null),
    ),
  ];
  const courseNames = new Map<string, string>();
  if (courseIds.length > 0) {
    const { data: courses, error } = await db
      .from('courses')
      .select('id, name')
      .eq('account_id', accountId)
      .in('id', courseIds);
    if (!error) {
      for (const c of ((courses ?? []) as unknown as Array<Record<string, unknown>>)) {
        courseNames.set(String(c['id']), String(c['name'] ?? ''));
      }
    }
  }

  return rows.map((row) => {
    const admission = admissionById.get(row.admission_id);
    const contactId =
      admission && admission['contact_id'] != null
        ? String(admission['contact_id'])
        : null;
    return {
      ...row,
      studentName: contactId ? contactNames.get(contactId) || null : null,
      courseName:
        admission && admission['course_id'] != null
          ? courseNames.get(String(admission['course_id'])) || null
          : null,
      batchName:
        admission && admission['batch_id'] != null
          ? batchNames.get(String(admission['batch_id'])) || null
          : null,
      admissionStatus:
        admission && admission['status'] != null
          ? String(admission['status'])
          : null,
    };
  });
}

/**
 * The staff queue: newest-created first, account-scoped, optionally
 * filtered by status and/or a single admission (the Student 360 view).
 */
export async function listFollowUps(
  db: SupabaseClient,
  accountId: string,
  options: ListFollowUpsOptions = {},
): Promise<FollowUpQueueEntry[]> {
  const status = options.status ?? 'all';
  const limit = normalizeQueueLimit(options.limit);

  let query = db
    .from('automation_follow_ups')
    .select('*')
    .eq('account_id', accountId);
  if (status !== 'all') query = query.eq('status', status);
  if (options.admissionId) {
    if (!isValidQueueUuid(options.admissionId)) {
      throw new SmartFollowUpsValidationError('admission ID is invalid');
    }
    query = query.eq('admission_id', options.admissionId);
  }

  const { data, error } = await query
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throwDbError('query automation_follow_ups');

  return hydrateQueueEntries(
    db,
    accountId,
    ((data ?? []) as unknown) as AutomationFollowUpRow[],
  );
}

/** Exact pending count for the queue header badge. */
export async function countPendingFollowUps(
  db: SupabaseClient,
  accountId: string,
): Promise<number> {
  const { count, error } = await db
    .from('automation_follow_ups')
    .select('id', { count: 'exact', head: true })
    .eq('account_id', accountId)
    .eq('status', 'pending');
  if (error) throwDbError('count pending follow-ups');
  return count ?? 0;
}

/**
 * Compact per-student feed for the Student 360 section: the latest
 * few follow-ups regardless of status so staff see "pending" AND
 * recently handled work in one glance.
 *
 * The admission ownership check mirrors getStudentHistory(): unknown
 * or foreign admissions are a plain 404.
 */
export async function listStudentFollowUps(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
  limit = 6,
): Promise<FollowUpQueueEntry[]> {
  if (!isValidQueueUuid(admissionId)) {
    throw new SmartFollowUpsValidationError('admission ID is required');
  }
  const { data: admission, error: admErr } = await db
    .from('admissions')
    .select('id')
    .eq('account_id', accountId)
    .eq('id', admissionId)
    .maybeSingle();
  if (admErr) throwDbError('verify the admission');
  if (!admission) {
    throw new SmartFollowUpsNotFoundError('Admission not found');
  }
  return listFollowUps(db, accountId, { admissionId, limit });
}

/**
 * Staff action on a PENDING follow-up: completed or dismissed.
 * Terminal states are immutable — re-completing an already completed
 * row is a conflict, not a silent no-op.
 */
export async function updateFollowUpStatus(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  id: string,
  status: unknown,
): Promise<AutomationFollowUpRow> {
  const invalidId = validateFollowUpId(id);
  if (invalidId) throw new SmartFollowUpsValidationError(invalidId);

  const invalidStatus = validateFollowUpStatusInput(status);
  if (invalidStatus) {
    throw new SmartFollowUpsValidationError(invalidStatus);
  }

  const { data: current, error: curErr } = await db
    .from('automation_follow_ups')
    .select('*')
    .eq('account_id', accountId)
    .eq('id', id)
    .maybeSingle();
  if (curErr) throwDbError('load the follow-up');
  const currentRow = current as AutomationFollowUpRow | null;
  if (!currentRow) {
    throw new SmartFollowUpsNotFoundError('Follow-up not found');
  }
  if (currentRow.status !== 'pending') {
    throw new SmartFollowUpsConflictError(
      `This follow-up is already ${currentRow.status}`,
    );
  }

  const { data, error } = await db
    .from('automation_follow_ups')
    .update({
      status: status as FollowUpActionStatus,
      completed_at: new Date().toISOString(),
      completed_by: userId,
    })
    .eq('account_id', accountId)
    .eq('id', id)
    .select('*')
    .single();
  if (error) throwDbError('update the follow-up');
  return data as AutomationFollowUpRow;
}

// ------------------------------------------------------------
// Execution core — trigger → follow-up → optional WhatsApp send
// ------------------------------------------------------------

export interface RunRuleInput {
  ruleKey: RuleKey;
  admissionId: string;
  /**
   * Stable, authoritative-event-derived key. The UNIQUE
   * (account_id, dedupe_key) constraint on automation_executions is
   * what makes repeated saves idempotent — callers must derive it
   * from identifiers that only change when the EVENT changes.
   */
  dedupeKey: string;
  title: string;
  description?: string | null;
  context?: Record<string, unknown> | null;
}

export type RuleRunOutcome =
  | { outcome: 'disabled' }
  | { outcome: 'duplicate' }
  | { outcome: 'open_follow_up'; followUpId: string }
  | {
      outcome: 'created';
      followUpId: string;
      messageStatus: 'sent' | 'failed' | null;
    };

/** Persist the final outcome fields of THIS attempt's history row. */
async function finalizeExecution(
  db: SupabaseClient,
  accountId: string,
  executionId: string,
  fields: Record<string, unknown>,
): Promise<void> {
  try {
    await db
      .from('automation_executions')
      .update(fields)
      .eq('account_id', accountId)
      .eq('id', executionId);
  } catch (error) {
    // History finalisation must never mask the primary result.
    console.error(
      '[smart-followups] failed to finalize the execution row:',
      error instanceof Error ? error.message : error,
    );
  }
}

/**
 * Run one automation rule for one student event.
 *
 * Stages (each independently visible in the DB):
 *   1. rule lookup — disabled/missing rules short-circuit silently,
 *   2. dedupe claim — INSERT into automation_executions with the
 *      caller's dedupe key; a UNIQUE violation means this exact event
 *      was already handled and we stand down ('duplicate'),
 *   3. soft dedupe — at most one PENDING follow-up per
 *      (rule, admission); an open one is reused, not duplicated,
 *   4. follow-up creation — pending, staff-visible,
 *   5. optional WhatsApp template send through the SHARED send core;
 *      failure marks the follow-up `message_status='failed'`, records
 *      the error on the execution row and PRESERVES the follow-up.
 *
 * Throws only on infrastructure failures; business outcomes are the
 * returned discriminated union.
 */
export async function runRuleForAdmission(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  input: RunRuleInput,
): Promise<RuleRunOutcome> {
  // 1. Rule lookup.
  const { data: ruleData, error: ruleErr } = await db
    .from('automation_rules')
    .select('*')
    .eq('account_id', accountId)
    .eq('rule_key', input.ruleKey)
    .maybeSingle();
  if (ruleErr) throwDbError('load the automation rule');
  const rule = (ruleData as AutomationRuleRow | null) ?? null;
  if (!rule || !rule.enabled) {
    return { outcome: 'disabled' };
  }

  const baseContext = input.context ?? {};

  // 2. Claim the dedupe key atomically (append-oriented history).
  let executionId: string;
  try {
    const { data: execution, error: execErr } = await db
      .from('automation_executions')
      .insert({
        account_id: accountId,
        automation_rule_id: rule.id,
        admission_id: input.admissionId,
        trigger_type: input.ruleKey,
        dedupe_key: input.dedupeKey,
        status: 'succeeded',
        context: baseContext,
      })
      .select('id')
      .single();
    if (execErr) throw execErr;
    executionId = String((execution as Record<string, unknown>)['id']);
  } catch (error) {
    if (isUniqueViolation(error)) {
      // Same authoritative event already processed — never re-run.
      return { outcome: 'duplicate' };
    }
    throwDbError('record the automation execution');
  }

  // 3. Soft dedupe: reuse an open follow-up instead of piling up.
  const { data: openRows, error: openErr } = await db
    .from('automation_follow_ups')
    .select('id')
    .eq('account_id', accountId)
    .eq('automation_rule_id', rule.id)
    .eq('admission_id', input.admissionId)
    .eq('status', 'pending')
    .limit(1);
  if (openErr) throwDbError('check for an open follow-up');
  const open = ((openRows ?? []) as Array<Record<string, unknown>>)[0];
  if (open) {
    await finalizeExecution(db, accountId, executionId, {
      context: { ...baseContext, follow_up: 'already_open' },
    });
    return { outcome: 'open_follow_up', followUpId: String(open['id']) };
  }

  // 4. Create the staff-visible follow-up.
  let followUpId: string;
  try {
    const { data: followUp, error: fuErr } = await db
      .from('automation_follow_ups')
      .insert({
        account_id: accountId,
        automation_rule_id: rule.id,
        admission_id: input.admissionId,
        trigger_type: input.ruleKey,
        title: input.title,
        description: input.description ?? null,
        status: 'pending',
        due_at: null,
        message_status: null,
        context: baseContext,
        created_by: userId,
      })
      .select('id')
      .single();
    if (fuErr) throw fuErr;
    followUpId = String((followUp as Record<string, unknown>)['id']);
  } catch (error) {
    await finalizeExecution(db, accountId, executionId, {
      status: 'failed',
      error_message: 'Failed to create the follow-up'.slice(0, 1000),
      context: baseContext,
    });
    throwDbError('create the follow-up');
  }

  // 5. Optional WhatsApp send — through the SHARED infrastructure.
  let messageStatus: 'sent' | 'failed' | null = null;
  let providerMessageId: string | null = null;
  let errorMessage: string | null = null;

  if (rule.template_id) {
    const { data: templateData, error: tplErr } = await db
      .from('message_templates')
      .select('id, name, language, body_text')
      .eq('id', rule.template_id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (tplErr) throwDbError('load the configured template');
    const template = (templateData as {
      id: string;
      name: string;
      language: string | null;
      body_text: string | null;
    } | null) ?? null;

    if (!template) {
      // The setting survives but the template is gone (deleted or from
      // another tenant). Record it; never invent fallback content.
      errorMessage = 'Configured WhatsApp template is unavailable';
    } else {
      try {
        const conversationId = await resolveStudentConversation(
          db,
          accountId,
          userId,
          input.admissionId,
        );

        // Resolve positional WhatsApp template parameters. Only the
        // installment_reminder rule supports variable templates (Phase 2B
        // Step 4); every other rule keeps its existing no-variable
        // behavior — params stays undefined and the send path omits the
        // body component entirely.
        let templateParams: string[] | undefined;
        if (input.ruleKey === 'installment_reminder' && template.body_text) {
          // Trusted student display name — resolved server-side from the
          // account-scoped contact, never from client input.
          const studentName = await resolveStudentName(
            db,
            accountId,
            input.admissionId,
          );
          const ctx = baseContext as Record<string, unknown>;
          const templateContext: InstallmentReminderContext = {
            student_name: studentName,
            installment_number: Number(ctx['installment_number']),
            installment_amount: Number(ctx['amount']),
            amount_paid: Number(ctx['amount_paid']),
            amount_remaining: Number(ctx['remaining_amount']),
            due_date: String(ctx['due_date']),
            days_until_due: Number(ctx['days_until_due']),
            days_overdue: Number(ctx['days_overdue']),
            reminder_state:
              (ctx['reminder_state'] as InstallmentReminderContext['reminder_state']) ??
              null,
          };
          // Resolution failures throw InstallmentTemplateParamsError —
          // caught below as a send failure; the follow-up is preserved
          // and an actionable error is recorded (never a malformed send).
          templateParams = resolveInstallmentReminderTemplateParams(
            templateContext,
            template.body_text,
          );
        }

        const sent = await sendMessageToConversation(db, accountId, {
          conversationId,
          messageType: 'template',
          contentText: null,
          templateName: template.name,
          templateLanguage: template.language ?? 'en_US',
          templateParams,
        });
        messageStatus = 'sent';
        providerMessageId = sent.whatsappMessageId ?? sent.messageId;
        await db
          .from('automation_follow_ups')
          .update({ message_status: 'sent' })
          .eq('account_id', accountId)
          .eq('id', followUpId);
      } catch (error) {
        // A failed send NEVER fails the follow-up — staff still act on
        // it; the failure is visible in the queue and execution log.
        // This catch ALSO covers template-parameter resolution failures
        // (InstallmentTemplateParamsError) — missing/unsupported
        // variables fail the send cleanly; the follow-up is preserved
        // and an actionable error is recorded instead of sending a
        // malformed WhatsApp request.
        messageStatus = 'failed';
        errorMessage =
          error instanceof Error ? error.message : 'WhatsApp send failed';
        console.error(
          '[smart-followups] template send failed:',
          errorMessage,
        );
        try {
          await db
            .from('automation_follow_ups')
            .update({ message_status: 'failed' })
            .eq('account_id', accountId)
            .eq('id', followUpId);
        } catch (updateError) {
          console.error(
            '[smart-followups] failed to mark the follow-up send failure:',
            updateError instanceof Error ? updateError.message : updateError,
          );
        }
      }
    }
  }

  // 6. Finalise THIS attempt's history row with its outcomes.
  await finalizeExecution(db, accountId, executionId, {
    context: {
      ...baseContext,
      follow_up_id: followUpId,
      ...(messageStatus ? { message_status: messageStatus } : {}),
    },
    ...(providerMessageId ? { message_id: providerMessageId } : {}),
    ...(errorMessage ? { error_message: errorMessage.slice(0, 1000) } : {}),
    status: 'succeeded',
  });

  return { outcome: 'created', followUpId, messageStatus };
}

// ------------------------------------------------------------
// Manual follow-up creation — Phase 13 AI actions
// ------------------------------------------------------------

/** Input for createFollowUpForAdmission(). */
export interface CreateManualFollowUpInput {
  /** Admission id (UUID) this follow-up is attached to. Re-checked
   *  for ownership against the caller's account inside the function. */
  admissionId: string;
  /** Human work-item headline (<= 200 chars, mirrors the DB CHECK). */
  title: string;
  description?: string | null;
  /** Optional deadline (ISO timestamp) stored as due_at. */
  dueAt?: string | null;
  /** Structured context rendered by the queue UI (may include plan id). */
  context?: Record<string, unknown>;
}

export type CreateManualFollowUpOutcome =
  | { outcome: 'created'; followUpId: string }
  | { outcome: 'open_follow_up'; followUpId: string };

/**
 * Authoritative creation path for a STAFF/AI-initiated follow-up
 * without an automation rule behind it (trigger_type='ai_action').
 *
 * Used by the Phase 13 approval executor so approved action plans land
 * in the SAME queue every automation writes to — no parallel table,
 * no direct INSERT from the ai-actions module.
 *
 * Guarantees:
 *   - admission ownership re-verified against account_id here; a
 *     foreign or unknown admission is a plain not-found error,
 *   - CANCELLED admissions are never followed up on (business rule),
 *   - at most one OPEN (pending) ai_action follow-up per admission:
 *     an existing one is reused instead of piling up duplicates.
 */
export async function createFollowUpForAdmission(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  input: CreateManualFollowUpInput,
): Promise<CreateManualFollowUpOutcome> {
  const trimmedTitle = typeof input.title === 'string' ? input.title.trim() : '';
  if (!isValidQueueUuid(input.admissionId ?? '')) {
    throw new SmartFollowUpsValidationError('admission ID is required');
  }
  if (trimmedTitle === '' || trimmedTitle.length > 200) {
    throw new SmartFollowUpsValidationError(
      'follow-up title must be 1-200 characters',
    );
  }
  const description = input.description?.trim() || null;
  if (description !== null && description.length > 1000) {
    throw new SmartFollowUpsValidationError(
      'follow-up description must be at most 1000 characters',
    );
  }

  // Ownership + eligibility: cancelled students are out of scope.
  const { data: admission, error: admErr } = await db
    .from('admissions')
    .select('id, status')
    .eq('account_id', accountId)
    .eq('id', input.admissionId)
    .maybeSingle();
  if (admErr) throwDbError('verify the admission');
  const admissionRow = (admission as { id: string; status: string } | null);
  if (!admissionRow) {
    throw new SmartFollowUpsNotFoundError('Admission not found');
  }
  if (admissionRow.status === 'cancelled') {
    throw new SmartFollowUpsValidationError(
      'This student is cancelled and cannot be followed up',
    );
  }

  // Soft dedupe: reuse an open ai_action follow-up instead of stacking.
  const { data: openRows, error: openErr } = await db
    .from('automation_follow_ups')
    .select('id')
    .eq('account_id', accountId)
    .eq('trigger_type', AI_ACTION_TRIGGER_TYPE)
    .eq('admission_id', input.admissionId)
    .eq('status', 'pending')
    .limit(1);
  if (openErr) throwDbError('check for an open follow-up');
  const open = ((openRows ?? []) as Array<Record<string, unknown>>)[0];
  if (open) {
    return { outcome: 'open_follow_up', followUpId: String(open['id']) };
  }

  const { data: followUp, error: fuErr } = await db
    .from('automation_follow_ups')
    .insert({
      account_id: accountId,
      automation_rule_id: null,
      admission_id: input.admissionId,
      trigger_type: AI_ACTION_TRIGGER_TYPE,
      title: trimmedTitle.slice(0, 200),
      description: description === null ? null : description.slice(0, 1000),
      status: 'pending',
      due_at: input.dueAt ?? null,
      context: input.context ?? {},
      created_by: userId,
    })
    .select('id')
    .single();
  if (fuErr) throwDbError('create the follow-up');

  return {
    outcome: 'created',
    followUpId: String((followUp as Record<string, unknown>)['id']),
  };
}


