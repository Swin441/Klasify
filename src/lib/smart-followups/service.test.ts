// ============================================================
// Smart follow-ups service tests — real domain behaviour over a
// scripted Supabase mock (same philosophy as fees/exams service
// tests): every case asserts ownership scoping, dedupe semantics or
// stage outcomes that would break real business behaviour if they
// regressed. The WhatsApp send core and conversation resolver are
// mocked at module boundary — everything between them is real code.
// ============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

// ------------------------------------------------------------
// Module-boundary mocks: messaging MUST go through these two.
// ------------------------------------------------------------
const { resolveStudentConversation, sendMessageToConversation } = vi.hoisted(
  () => ({
    resolveStudentConversation: vi.fn(),
    sendMessageToConversation: vi.fn(),
  }),
);

vi.mock('@/lib/communications/service', () => ({
  resolveStudentConversation,
}));
vi.mock('@/lib/whatsapp/send-message', () => ({
  SendMessageError: class extends Error {},
  sendMessageToConversation,
}));

import {
  SmartFollowUpsConflictError,
  SmartFollowUpsNotFoundError,
  SmartFollowUpsValidationError,
  countPendingFollowUps,
  listAutomationRules,
  listFollowUps,
  runRuleForAdmission,
  updateAutomationRule,
  updateFollowUpStatus,
} from './service';

// ------------------------------------------------------------
// Scripted Supabase mock — FIFO results per table + op recording.
// ------------------------------------------------------------
type DbError = { code?: string; message?: string };
type QueryResult = { data: unknown; error: DbError | null; count?: number };

const ok = (data: unknown): QueryResult => ({ data, error: null });
const dbErr = (message: string): QueryResult => ({
  data: null,
  error: { message },
});
const uniqueErr = (): QueryResult => ({
  data: null,
  error: {
    code: '23505',
    message:
      'duplicate key value violates unique constraint "automation_executions_dedupe_unique"',
  },
});

function makeDb(tables: Record<string, QueryResult | QueryResult[]> = {}) {
  const queues = new Map<string, QueryResult[]>();
  for (const [table, cfg] of Object.entries(tables)) {
    queues.set(table, Array.isArray(cfg) ? [...cfg] : [cfg]);
  }
  const calls: Array<{
    table: string;
    op: string;
    column?: string;
    value?: unknown;
    payload?: unknown;
  }> = [];

  const next = (table: string): QueryResult => {
    const queue = queues.get(table) ?? [];
    return queue.length > 0 ? (queue.shift() as QueryResult) : ok(null);
  };

  function builder(table: string): Record<string, unknown> {
    const b = {
      from: (t: string) => builder(t),
      select: () => builder(table),
      eq: (column: string, value: unknown) => {
        calls.push({ table, op: 'eq', column, value });
        return builder(table);
      },
      in: () => builder(table),
      order: () => builder(table),
      limit: () => builder(table),
      insert: (payload: unknown) => {
        calls.push({ table, op: 'insert', payload });
        return builder(table);
      },
      update: (payload: unknown) => {
        calls.push({ table, op: 'update', payload });
        return builder(table);
      },
      upsert: async (payload: unknown, opts?: unknown) => {
        calls.push({ table, op: 'upsert', payload });
        void opts;
        return next(`upsert:${table}`);
      },
      maybeSingle: () => Promise.resolve(next(table)),
      single: () => Promise.resolve(next(table)),
      then: (
        resolve: (value: QueryResult) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => Promise.resolve(next(table)).then(resolve, reject),
    };
    return b;
  }

  return {
    client: { from: (t: string) => builder(t) } as unknown as SupabaseClient,
    calls,
    ops(op: string, table?: string) {
      return calls.filter((c) => c.op === op && (!table || c.table === table));
    },
    eqs(column: string, value: unknown, table?: string) {
      return calls.some(
        (c) =>
          c.op === 'eq' &&
          c.column === column &&
          c.value === value &&
          (!table || c.table === table),
      );
    },
  };
}

// ------------------------------------------------------------
// Fixtures
// ------------------------------------------------------------
const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ADMISSION = '11111111-1111-4111-8111-111111111111';
const TEMPLATE_ID = '22222222-2222-4222-8222-222222222222';
const RULE_ID = '44444444-4444-4444-8444-444444444444';
const FOLLOW_UP_ID = '55555555-5555-4555-8555-555555555555';

function ruleRow(overrides: Record<string, unknown> = {}) {
  return {
    id: RULE_ID,
    account_id: ACCOUNT,
    rule_key: 'low_attendance',
    name: 'Low attendance alert',
    enabled: true,
    threshold: 75,
    template_id: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function followUpRow(overrides: Record<string, unknown> = {}) {
  return {
    id: FOLLOW_UP_ID,
    account_id: ACCOUNT,
    admission_id: ADMISSION,
    automation_rule_id: RULE_ID,
    trigger_type: 'fee_outstanding',
    title: 'Fee payment reminder',
    description: null,
    status: 'pending',
    due_at: null,
    message_status: null,
    context: {},
    completed_at: null,
    completed_by: null,
    created_by: USER,
    created_at: '2026-01-02T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  // vitest clearMocks also runs, but keep intent explicit for the
  // messaging boundary.
  resolveStudentConversation.mockReset();
  sendMessageToConversation.mockReset();
});

// ------------------------------------------------------------
// Automation rules — configuration
// ------------------------------------------------------------

describe('listAutomationRules', () => {
  it('seeds the six defaults once and returns canonical order', async () => {
    const seeded = [
      ruleRow({ rule_key: 'attendance_absent', threshold: null }),
      ruleRow({ rule_key: 'low_attendance' }),
      ruleRow({ rule_key: 'fee_outstanding', threshold: null }),
      ruleRow({ rule_key: 'admission_welcome', threshold: null }),
      ruleRow({ rule_key: 'exam_result', threshold: null }),
      ruleRow({ rule_key: 'installment_reminder', threshold: 3 }),
    ];
    const db = makeDb({
      automation_rules: [ok([]), ok(seeded)],
      'upsert:automation_rules': ok(null),
    });

    const rules = await listAutomationRules(db.client, ACCOUNT);

    expect(rules.map((r) => r.rule_key)).toEqual([
      'attendance_absent',
      'low_attendance',
      'fee_outstanding',
      'admission_welcome',
      'exam_result',
      'installment_reminder',
    ]);
    const upserts = db.ops('upsert', 'automation_rules');
    expect(upserts).toHaveLength(1);
    const payload = upserts[0].payload as Array<Record<string, unknown>>;
    expect(payload).toHaveLength(6);
    const low = payload.find((p) => p['rule_key'] === 'low_attendance');
    expect(low?.['threshold']).toBe(75);
    const installment = payload.find(
      (p) => p['rule_key'] === 'installment_reminder',
    );
    expect(installment?.['threshold']).toBe(3);
    expect(db.eqs('account_id', ACCOUNT, 'automation_rules')).toBe(true);
  });

  it('never seeds when every default already exists (#2 idempotent)', async () => {
    const existing = [
      ruleRow({ rule_key: 'attendance_absent', threshold: null }),
      ruleRow({ rule_key: 'low_attendance' }),
      ruleRow({ rule_key: 'fee_outstanding', threshold: null }),
      ruleRow({ rule_key: 'admission_welcome', threshold: null }),
      ruleRow({ rule_key: 'exam_result', threshold: null }),
      ruleRow({ rule_key: 'installment_reminder', threshold: 3 }),
    ];
    const db = makeDb({ automation_rules: ok(existing) });

    await listAutomationRules(db.client, ACCOUNT);

    expect(db.ops('upsert', 'automation_rules')).toHaveLength(0);
  });
});

describe('updateAutomationRule', () => {
  it('persists an enabled toggle scoped to the account (#1, #3)', async () => {
    const current = ruleRow({ id: 'r1', rule_key: 'fee_outstanding', threshold: null });
    const updated = { ...current, enabled: false };
    const db = makeDb({ automation_rules: [ok(current), ok(updated)] });

    const result = await updateAutomationRule(db.client, ACCOUNT, RULE_ID, {
      enabled: false,
    });

    expect(result.enabled).toBe(false);
    expect(db.eqs('account_id', ACCOUNT, 'automation_rules')).toBe(true);
    const updates = db.ops('update', 'automation_rules');
    expect(updates).toHaveLength(1);
    expect(updates[0].payload).toEqual({ enabled: false });
  });

  it('rejects a threshold on rules that do not support one', async () => {
    const db = makeDb({
      automation_rules: ok(
        ruleRow({ id: 'r1', rule_key: 'fee_outstanding', threshold: null }),
      ),
    });

    await expect(
      updateAutomationRule(db.client, ACCOUNT, RULE_ID, { threshold: 50 }),
    ).rejects.toThrow(SmartFollowUpsValidationError);
  });

  it('accepts and persists a threshold on installment_reminder (Phase 2B)', async () => {
    const current = ruleRow({
      id: 'r2',
      rule_key: 'installment_reminder',
      threshold: 3,
    });
    const updated = { ...current, threshold: 7 };
    const db = makeDb({ automation_rules: [ok(current), ok(updated)] });

    const result = await updateAutomationRule(db.client, ACCOUNT, RULE_ID, {
      threshold: 7,
    });

    expect(result.threshold).toBe(7);
    const updates = db.ops('update', 'automation_rules');
    expect(updates).toHaveLength(1);
    expect(updates[0].payload).toEqual({ threshold: 7 });
  });

  it('rejects out-of-range thresholds for installment_reminder before the DB', async () => {
    const db = makeDb({});

    await expect(
      updateAutomationRule(db.client, ACCOUNT, RULE_ID, { threshold: 0 }),
    ).rejects.toThrow(SmartFollowUpsValidationError);
    await expect(
      updateAutomationRule(db.client, ACCOUNT, RULE_ID, { threshold: 100 }),
    ).rejects.toThrow(SmartFollowUpsValidationError);
    expect(db.calls).toHaveLength(0);
  });

  it('404s a foreign or unknown rule instead of leaking it (#5, #29)', async () => {
    const db = makeDb({ automation_rules: ok(null) });

    await expect(
      updateAutomationRule(db.client, ACCOUNT, RULE_ID, { enabled: true }),
    ).rejects.toThrow(SmartFollowUpsNotFoundError);
  });

  it('rejects an invalid uuid before touching the database', async () => {
    const db = makeDb({});
    await expect(
      updateAutomationRule(db.client, ACCOUNT, 'garbage', { enabled: true }),
    ).rejects.toThrow(SmartFollowUpsValidationError);
    expect(db.calls).toHaveLength(0);
  });

  it('verifies a configured template belongs to the SAME account', async () => {
    const low = ruleRow();
    // Foreign/missing template → clean 404, rule untouched.
    const missDb = makeDb({
      automation_rules: ok(low),
      message_templates: ok(null),
    });
    await expect(
      updateAutomationRule(missDb.client, ACCOUNT, low.id, {
        template_id: TEMPLATE_ID,
      }),
    ).rejects.toThrow(/WhatsApp template not found/);

    // Owned template → proceeds to persist.
    const updated = { ...low, template_id: TEMPLATE_ID };
    const hitDb = makeDb({
      automation_rules: [ok(low), ok(updated)],
      message_templates: ok({ id: TEMPLATE_ID }),
    });
    const result = await updateAutomationRule(hitDb.client, ACCOUNT, low.id, {
      template_id: TEMPLATE_ID,
    });
    expect(result.template_id).toBe(TEMPLATE_ID);
  });
});

// ------------------------------------------------------------
// Follow-up queue — reads, hydration, staff transitions
// ------------------------------------------------------------

describe('listFollowUps', () => {
  it('scopes by account + status and hydrates student context (#6)', async () => {
    const row = followUpRow({
      admission_id: ADMISSION,
      status: 'pending',
      created_at: '2026-03-01T05:00:00Z',
    });
    const db = makeDb({
      automation_follow_ups: ok([row]),
      admissions: ok([
        {
          id: ADMISSION,
          status: 'admitted',
          contact_id: 'ct-1',
          batch_id: 'bt-1',
          course_id: 'cs-1',
        },
      ]),
      contacts: ok([{ id: 'ct-1', name: 'Asha Verma' }]),
      batches: ok([{ id: 'bt-1', name: 'Batch A' }]),
      courses: ok([{ id: 'cs-1', name: 'Mathematics' }]),
    });

    const entries = await listFollowUps(db.client, ACCOUNT, {
      status: 'pending',
    });

    expect(entries).toHaveLength(1);
    expect(entries[0].studentName).toBe('Asha Verma');
    expect(entries[0].batchName).toBe('Batch A');
    expect(entries[0].courseName).toBe('Mathematics');
    expect(entries[0].admissionStatus).toBe('admitted');
    // Tenant scoping is explicit on every query.
    expect(db.eqs('account_id', ACCOUNT, 'automation_follow_ups')).toBe(true);
    expect(db.eqs('status', 'pending', 'automation_follow_ups')).toBe(true);
  });

  it('returns rows even when the admission no longer hydrates', async () => {
    const db = makeDb({
      automation_follow_ups: ok([followUpRow()]),
      admissions: ok([]),
    });

    const entries = await listFollowUps(db.client, ACCOUNT, { status: 'all' });
    expect(entries).toHaveLength(1);
    expect(entries[0].studentName).toBeNull();
  });
});

describe('countPendingFollowUps (#34)', () => {
  it('reads the exact pending count for this account only', async () => {
    const db = makeDb({
      automation_follow_ups: { data: null, error: null, count: 7 },
    });

    const count = await countPendingFollowUps(db.client, ACCOUNT);

    expect(count).toBe(7);
    expect(db.eqs('account_id', ACCOUNT, 'automation_follow_ups')).toBe(true);
    expect(db.eqs('status', 'pending', 'automation_follow_ups')).toBe(true);
  });
});

describe('updateFollowUpStatus (#7, #8, #9)', () => {
  it('transitions pending → completed recording who and when', async () => {
    const current = followUpRow();
    const completed = {
      ...current,
      status: 'completed',
      completed_by: USER,
      completed_at: '2026-03-02T00:00:00.000Z',
    };
    const db = makeDb({
      automation_follow_ups: [ok(current), ok(completed)],
    });

    const result = await updateFollowUpStatus(
      db.client,
      ACCOUNT,
      USER,
      current.id,
      'completed',
    );

    expect(result.status).toBe('completed');
    const updates = db.ops('update', 'automation_follow_ups');
    expect(updates).toHaveLength(1);
    const payload = updates[0].payload as Record<string, unknown>;
    expect(payload['status']).toBe('completed');
    expect(payload['completed_by']).toBe(USER);
    expect(typeof payload['completed_at']).toBe('string');
  });

  it('transitions pending → dismissed', async () => {
    const current = followUpRow();
    const db = makeDb({
      automation_follow_ups: [ok(current), ok({ ...current, status: 'dismissed' })],
    });

    const result = await updateFollowUpStatus(
      db.client,
      ACCOUNT,
      USER,
      current.id,
      'dismissed',
    );
    expect(result.status).toBe('dismissed');
  });

  it('rejects terminal states with a conflict, not a silent no-op', async () => {
    const db = makeDb({
      automation_follow_ups: ok(followUpRow({ status: 'completed' })),
    });

    await expect(
      updateFollowUpStatus(db.client, ACCOUNT, USER, FOLLOW_UP_ID, 'dismissed'),
    ).rejects.toThrow(SmartFollowUpsConflictError);
  });

  it('404s foreign or unknown follow-ups (#8)', async () => {
    const db = makeDb({ automation_follow_ups: ok(null) });
    await expect(
      updateFollowUpStatus(db.client, ACCOUNT, USER, FOLLOW_UP_ID, 'completed'),
    ).rejects.toThrow(SmartFollowUpsNotFoundError);
  });

  it('rejects invalid target statuses like reopening (#9)', async () => {
    const db = makeDb({});
    await expect(
      updateFollowUpStatus(db.client, ACCOUNT, USER, FOLLOW_UP_ID, 'pending'),
    ).rejects.toThrow(SmartFollowUpsValidationError);
    expect(db.calls).toHaveLength(0);
  });
});

// ------------------------------------------------------------
// Execution core — trigger → follow-up → optional WhatsApp send
// ------------------------------------------------------------

describe('runRuleForAdmission', () => {
  it('short-circuits silently when the rule is disabled or missing', async () => {
    const missing = makeDb({ automation_rules: ok(null) });
    expect(
      await runRuleForAdmission(missing.client, ACCOUNT, USER, {
        ruleKey: 'fee_outstanding',
        admissionId: ADMISSION,
        dedupeKey: 'k1',
        title: 't',
      }),
    ).toEqual({ outcome: 'disabled' });
    expect(missing.ops('insert', 'automation_executions')).toHaveLength(0);

    const disabled = makeDb({
      automation_rules: ok(ruleRow({ enabled: false, threshold: null })),
    });
    expect(
      await runRuleForAdmission(disabled.client, ACCOUNT, USER, {
        ruleKey: 'low_attendance',
        admissionId: ADMISSION,
        dedupeKey: 'k2',
        title: 't',
      }),
    ).toEqual({ outcome: 'disabled' });
    expect(disabled.ops('insert', 'automation_executions')).toHaveLength(0);
  });

  it('creates an execution + pending follow-up without sending when no template is configured (#25)', async () => {
    const db = makeDb({
      automation_rules: ok(
        ruleRow({ rule_key: 'attendance_absent', threshold: null }),
      ),
      automation_executions: ok({ id: 'exec-1' }),
      automation_follow_ups: [ok([]), ok({ id: 'fu-1' })],
    });

    const outcome = await runRuleForAdmission(db.client, ACCOUNT, USER, {
      ruleKey: 'attendance_absent',
      admissionId: ADMISSION,
      dedupeKey: `attendance_absent:${ACCOUNT}:${ADMISSION}:sess-1`,
      title: 'Attendance: student marked absent',
      description: 'Marked absent.',
      context: { session_id: 'sess-1' },
    });

    expect(outcome).toEqual({
      outcome: 'created',
      followUpId: 'fu-1',
      messageStatus: null,
    });
    expect(sendMessageToConversation).not.toHaveBeenCalled();

    const execInsert = db.ops('insert', 'automation_executions')[0]
      .payload as Record<string, unknown>;
    expect(execInsert['dedupe_key']).toBe(
      `attendance_absent:${ACCOUNT}:${ADMISSION}:sess-1`,
    );
    expect(execInsert['account_id']).toBe(ACCOUNT);

    const fuInsert = db.ops('insert', 'automation_follow_ups')[0]
      .payload as Record<string, unknown>;
    expect(fuInsert['status']).toBe('pending');
    expect(fuInsert['created_by']).toBe(USER);
    expect(db.eqs('account_id', ACCOUNT, 'automation_follow_ups')).toBe(true);
  });

  it('stands down when the dedupe key was already claimed (#11, #12, #15)', async () => {
    const db = makeDb({
      automation_rules: ok(ruleRow()),
      automation_executions: uniqueErr(),
    });

    const outcome = await runRuleForAdmission(db.client, ACCOUNT, USER, {
      ruleKey: 'low_attendance',
      admissionId: ADMISSION,
      dedupeKey: 'already-seen',
      title: 'Low attendance alert',
    });

    expect(outcome).toEqual({ outcome: 'duplicate' });
    // No second execution attempt and NO duplicate follow-up.
    expect(db.ops('insert', 'automation_follow_ups')).toHaveLength(0);
    expect(db.ops('insert', 'automation_executions')).toHaveLength(1);
  });

  it('reuses an open follow-up instead of piling up duplicates', async () => {
    const db = makeDb({
      automation_rules: ok(ruleRow()),
      automation_executions: ok({ id: 'exec-2' }),
      automation_follow_ups: ok([{ id: 'open-1' }]),
    });

    const outcome = await runRuleForAdmission(db.client, ACCOUNT, USER, {
      ruleKey: 'low_attendance',
      admissionId: ADMISSION,
      dedupeKey: 'fresh-key',
      title: 'Low attendance alert',
    });

    expect(outcome).toEqual({ outcome: 'open_follow_up', followUpId: 'open-1' });
    expect(db.ops('insert', 'automation_follow_ups')).toHaveLength(0);
  });
});

describe('runRuleForAdmission messaging', () => {
  it('sends through the shared messaging abstraction when a template is configured (#24)', async () => {
    resolveStudentConversation.mockResolvedValue('conv-9');
    sendMessageToConversation.mockResolvedValue({
      messageId: 'm-1',
      whatsappMessageId: 'wam-1',
    });
    const db = makeDb({
      automation_rules: ok(ruleRow({ template_id: TEMPLATE_ID })),
      automation_executions: ok({ id: 'exec-3' }),
      automation_follow_ups: [ok([]), ok({ id: 'fu-3' }), ok(null)],
      message_templates: ok({
        id: TEMPLATE_ID,
        name: 'exam_update',
        language: 'en_US',
      }),
    });

    const outcome = await runRuleForAdmission(db.client, ACCOUNT, USER, {
      ruleKey: 'exam_result',
      admissionId: ADMISSION,
      dedupeKey: `exam_result:${ACCOUNT}:${ADMISSION}:exam-1`,
      title: 'Exam result published',
    });

    expect(outcome).toEqual({
      outcome: 'created',
      followUpId: 'fu-3',
      messageStatus: 'sent',
    });
    expect(resolveStudentConversation).toHaveBeenCalledWith(
      db.client,
      ACCOUNT,
      USER,
      ADMISSION,
    );
    expect(sendMessageToConversation).toHaveBeenCalledTimes(1);
    expect(sendMessageToConversation).toHaveBeenCalledWith(
      db.client,
      ACCOUNT,
      expect.objectContaining({
        conversationId: 'conv-9',
        messageType: 'template',
        contentText: null,
        templateName: 'exam_update',
        templateLanguage: 'en_US',
      }),
    );
    // The follow-up records the successful send.
    expect(
      db
        .ops('update', 'automation_follow_ups')
        .some(
          (c) =>
            (c.payload as Record<string, unknown>)['message_status'] === 'sent',
        ),
    ).toBe(true);
  });

  it('preserves the follow-up and records failure when the send fails (#26, #27)', async () => {
    resolveStudentConversation.mockResolvedValue('conv-8');
    sendMessageToConversation.mockRejectedValue(new Error('Meta unreachable'));
    const db = makeDb({
      automation_rules: ok(ruleRow({ template_id: TEMPLATE_ID })),
      automation_executions: [ok({ id: 'exec-4' }), ok(null)],
      automation_follow_ups: [ok([]), ok({ id: 'fu-4' }), ok(null), ok(null)],
      message_templates: ok({
        id: TEMPLATE_ID,
        name: 'absent_alert',
        language: null,
      }),
    });

    const outcome = await runRuleForAdmission(db.client, ACCOUNT, USER, {
      ruleKey: 'attendance_absent',
      admissionId: ADMISSION,
      dedupeKey: 'key-failure',
      title: 'Attendance: student marked absent',
    });

    expect(outcome).toEqual({
      outcome: 'created',
      followUpId: 'fu-4',
      messageStatus: 'failed',
    });
    // Exactly ONE send attempt per request — never a retry loop.
    expect(sendMessageToConversation).toHaveBeenCalledTimes(1);
    // The follow-up survives with a visible failed marker.
    expect(
      db
        .ops('update', 'automation_follow_ups')
        .some(
          (c) =>
            (c.payload as Record<string, unknown>)['message_status'] ===
            'failed',
        ),
    ).toBe(true);
    // The execution history carries the error.
    const finalized = db
      .ops('update', 'automation_executions')
      .map((c) => c.payload as Record<string, unknown>);
    expect(
      finalized.some((p) =>
        String(p['error_message']).includes('Meta unreachable'),
      ),
    ).toBe(true);
  });

  it('records an unavailable configured template without inventing content', async () => {
    const db = makeDb({
      automation_rules: ok(ruleRow({ template_id: TEMPLATE_ID })),
      automation_executions: [ok({ id: 'exec-5' }), ok(null)],
      automation_follow_ups: [ok([]), ok({ id: 'fu-5' }), ok(null)],
      message_templates: ok(null),
    });

    const outcome = await runRuleForAdmission(db.client, ACCOUNT, USER, {
      ruleKey: 'fee_outstanding',
      admissionId: ADMISSION,
      dedupeKey: 'key-tpl-missing',
      title: 'Fee payment reminder',
    });

    expect(outcome).toEqual({
      outcome: 'created',
      followUpId: 'fu-5',
      messageStatus: null,
    });
    expect(sendMessageToConversation).not.toHaveBeenCalled();
    const finalized = db
      .ops('update', 'automation_executions')
      .map((c) => c.payload as Record<string, unknown>);
    expect(
      finalized.some((p) =>
        /template is unavailable/.test(String(p['error_message'])),
      ),
    ).toBe(true);
  });

  it('marks the execution failed when the follow-up insert fails', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    try {
      // First terminal op on automation_follow_ups is the open-check
      // (empty), the second is the insert that explodes.
      const db = makeDb({
        automation_rules: ok(ruleRow()),
        automation_executions: [ok({ id: 'exec-6' }), ok(null)],
        automation_follow_ups: [ok([]), dbErr('insert exploded')],
      });

      await expect(
        runRuleForAdmission(db.client, ACCOUNT, USER, {
          ruleKey: 'admission_welcome',
          admissionId: ADMISSION,
          dedupeKey: 'key-insert-fail',
          title: 'New admission welcome',
        }),
      ).rejects.toThrow(/Failed to create the follow-up/);

      const finalized = db
        .ops('update', 'automation_executions')
        .map((c) => c.payload as Record<string, unknown>);
      expect(finalized.some((p) => p['status'] === 'failed')).toBe(true);
    } finally {
      consoleError.mockRestore();
    }
  });
});
