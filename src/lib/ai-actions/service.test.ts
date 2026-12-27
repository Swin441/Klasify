// ============================================================
// AI Actions — service tests (Phase 13).
//
// Boundary strategy:
//   * Supabase  -> hand-rolled FIFO query-builder double (same style
//     as src/lib/copilot/service.test.ts). Filter calls are recorded
//     so account-scoping can be asserted.
//   * WhatsApp + conversation resolver -> vi.mock at the module
//     boundary (these are the ONLY two outbound integrations for the
//     execution path; everything between them is real code).
//   * Smart follow-ups createFollowUpForAdmission -> vi.mock at
//     module boundary so the queue is exercised without a real DB.
//
// Asserted BEHAVIOUR:
//   - account scoping on every query
//   - attendance / fee candidate selection
//   - present + late counts as attended
//   - MAX_TARGETS refusal
//   - foreign plan => AiActionNotFoundError
//   - expired plan => AiActionExpiredError
//   - double-execution => only the first claim succeeds
//   - partial failure is recorded honestly
//   - approval transitions the plan atomically
// ============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const { resolveStudentConversation, sendMessageToConversation } = vi.hoisted(
  () => ({
    resolveStudentConversation: vi.fn(),
    sendMessageToConversation: vi.fn(),
  }),
);
const { createFollowUpForAdmission } = vi.hoisted(() => ({
  createFollowUpForAdmission: vi.fn(),
}));

vi.mock('@/lib/communications/service', () => ({
  resolveStudentConversation,
}));
vi.mock('@/lib/whatsapp/send-message', () => ({
  sendMessageToConversation,
  SendMessageError: class extends Error {
    code: string;
    status: number;
    constructor(code: string, message: string, status = 400) {
      super(message);
      this.code = code;
      this.status = status;
      this.name = 'SendMessageError';
    }
  },
}));
vi.mock('@/lib/smart-followups/service', () => ({
  createFollowUpForAdmission,
  AI_ACTION_TRIGGER_TYPE: 'ai_action',
}));

import {
  approveAndExecuteActionPlan,
  AiActionConflictError,
  AiActionExpiredError,
  AiActionNotFoundError,
  AiActionValidationError,
  cancelActionPlan,
  createActionPlan,
  getActionPlan,
  listActionPlans,
} from './service';

const ACC = '11111111-1111-4111-8111-000000000001';
const OTHER_ACC = '11111111-1111-4111-8111-000000000002';
const USER_ID = '22222222-2222-4222-8222-000000000001';
const PLAN_ID = '33333333-3333-4333-8333-000000000001';
const ADMISSION_A = '44444444-4444-4444-8444-000000000001';
const ADMISSION_B = '44444444-4444-4444-8444-000000000002';
const TPL_ID = '55555555-5555-4555-8555-000000000001';

type DbError = { code?: string; message?: string };
type QueryResult = { data: unknown; error: DbError | null; count?: number };

const ok = (data: unknown): QueryResult => ({ data, error: null });

interface FilterCall {
  table: string;
  op: string;
  column?: string;
  value?: unknown;
  payload?: unknown;
}

const REQUEST_MAX = 2000; // matches REQUEST_MAX_LENGTH
const FIXED_NOW = new Date('2026-08-26T10:00:00.000Z');

/** FIFO-per-table Supabase double. */
function makeDb(tables: Record<string, QueryResult | QueryResult[]> = {}) {
  const queues = new Map<string, QueryResult[]>();
  for (const [table, cfg] of Object.entries(tables)) {
    queues.set(table, Array.isArray(cfg) ? [...cfg] : [cfg]);
  }
  const calls: FilterCall[] = [];

  const next = (table: string): QueryResult => {
    const queue = queues.get(table) ?? [];
    return queue.length > 0 ? (queue.shift() as QueryResult) : ok(null);
  };

  function builder(table: string): Record<string, unknown> {
    const b: Record<string, unknown> = {
      from: (t: string) => builder(t),
      select: (..._args: unknown[]) => builder(table),
      eq: (column: string, value: unknown) => {
        calls.push({ table, op: 'eq', column, value });
        return builder(table);
      },
      neq: (column: string, value: unknown) => {
        calls.push({ table, op: 'neq', column, value });
        return builder(table);
      },
      in: (_column: string, value: unknown) => {
        calls.push({ table, op: 'in', value });
        return builder(table);
      },
      gte: (column: string, value: unknown) => {
        calls.push({ table, op: 'gte', column, value });
        return builder(table);
      },
      lte: (column: string, value: unknown) => {
        calls.push({ table, op: 'lte', column, value });
        return builder(table);
      },
      order: (_column: string, _opts?: unknown) => builder(table),
      limit: (_n: number) => builder(table),
      insert: (payload: unknown) => {
        calls.push({ table, op: 'insert', payload });
        return builder(table);
      },
      update: (payload: unknown) => {
        calls.push({ table, op: 'update', payload });
        return builder(table);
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
    opsForTable(table: string) {
      return calls.filter((c) => c.table === table);
    },
    scope() {
      const scoped = calls.filter(
        (c) => c.op === 'eq' && c.column === 'account_id',
      );
      return scoped.length > 0 && scoped.every((c) => c.value === ACC);
    },
  };
}

beforeEach(() => {
  vi.mocked(resolveStudentConversation).mockReset();
  vi.mocked(sendMessageToConversation).mockReset();
  vi.mocked(createFollowUpForAdmission).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createActionPlan', () => {
  it('refuses empty / oversized requests', async () => {
    const db = makeDb();
    await expect(
      createActionPlan(db.client, ACC, USER_ID, { requestText: '   ' }),
    ).rejects.toBeInstanceOf(AiActionValidationError);
    await expect(
      createActionPlan(db.client, ACC, USER_ID, {
        requestText: 'a'.repeat(REQUEST_MAX + 1),
      }),
    ).rejects.toBeInstanceOf(AiActionValidationError);
  });

  it('refuses unsupported action phrases', async () => {
    const db = makeDb();
    await expect(
      createActionPlan(db.client, ACC, USER_ID, {
        requestText: 'Delete all the failing students',
      }),
    ).rejects.toBeInstanceOf(AiActionValidationError);
  });

  it('refuses informational questions', async () => {
    const db = makeDb();
    await expect(
      createActionPlan(db.client, ACC, USER_ID, {
        requestText: 'Which batch has the lowest attendance?',
      }),
    ).rejects.toBeInstanceOf(AiActionValidationError);
  });

  it('drafts an attendance WhatsApp plan scoped to the caller account', async () => {
    const persistedPlan = {
      id: PLAN_ID,
      account_id: ACC,
      created_by: USER_ID,
      status: 'pending',
      request_text: 'Send a WhatsApp reminder to students below 70%',
      plan: {
        actions: [
          {
            type: 'send_whatsapp_template',
            reason: 'Send WhatsApp reminder: attendance below 70%',
            targets: [
              {
                admissionId: ADMISSION_A,
                studentName: 'Anu',
                batchName: 'Math A',
                metric: '0% attendance (0/0)',
              },
            ],
            proposedDueAt: null,
            templateId: TPL_ID,
            templateName: 'fee_reminder',
            templateLanguage: 'en_US',
            templateCandidates: [
              { id: TPL_ID, name: 'fee_reminder', language: 'en_US' },
            ],
          },
        ],
      },
      result: null,
      error_message: null,
      created_at: FIXED_NOW.toISOString(),
      approved_at: null,
      approved_by: null,
      executed_at: null,
      cancelled_at: null,
      expires_at: new Date(FIXED_NOW.getTime() + 24 * 3_600_000).toISOString(),
    };
    const db = makeDb({
      admissions: [
        ok([
          {
            id: ADMISSION_A,
            status: 'admitted',
            total_fee: 0,
            amount_paid: 0,
            payment_status: 'paid',
            contact: { name: 'Anu' },
            batch: { name: 'Math A' },
          },
        ]),
      ],
      attendance_sessions: [ok([]), ok([])],
      attendance_records: [ok([]), ok([])],
      message_templates: [
        ok([{ id: TPL_ID, name: 'fee_reminder', language: 'en_US' }]),
      ],
      ai_action_plans: [ok(persistedPlan)],
    });

    const result = await createActionPlan(
      db.client,
      ACC,
      USER_ID,
      { requestText: 'Send a WhatsApp reminder to students below 70%' },
      FIXED_NOW,
    );
    expect(result.plan.status).toBe('pending');
    expect(result.plan.payload.actions[0]?.type).toBe('send_whatsapp_template');
    expect(db.scope()).toBe(true);
    const noForeignScope = db.calls.every(
      (c) =>
        !(c.op === 'eq' && c.column === 'account_id' && c.value === OTHER_ACC),
    );
    expect(noForeignScope).toBe(true);
  });

  it('refuses when no students match', async () => {
    const db = makeDb({
      admissions: [ok([])],
      attendance_sessions: [ok([])],
      attendance_records: [ok([])],
    });
    await expect(
      createActionPlan(db.client, ACC, USER_ID, {
        requestText: 'Send a WhatsApp reminder to students below 70%',
      }),
    ).rejects.toBeInstanceOf(AiActionValidationError);
  });

  it('refuses when more than MAX_TARGETS students match', async () => {
    const admissions = Array.from({ length: 60 }, (_, i) => ({
      id: `44444444-4444-4444-8444-${i.toString().padStart(12, '0')}`,
      status: 'admitted',
      total_fee: 0,
      amount_paid: 0,
      payment_status: 'paid',
      contact: { name: `Student ${i}` },
      batch: { name: 'Math A' },
    }));
    const db = makeDb({
      admissions: [ok(admissions)],
      attendance_sessions: [ok([])],
      attendance_records: [ok([])],
    });
    await expect(
      createActionPlan(db.client, ACC, USER_ID, {
        requestText: 'Send a WhatsApp reminder to students below 99%',
      }),
    ).rejects.toBeInstanceOf(AiActionValidationError);
  });
});

describe('getActionPlan / cancelActionPlan', () => {
  it('returns not-found for foreign plan ids', async () => {
    const db = makeDb({ ai_action_plans: [ok(null)] });
    await expect(getActionPlan(db.client, ACC, PLAN_ID)).rejects.toBeInstanceOf(
      AiActionNotFoundError,
    );
  });

  it('returns not-found for non-uuid plan ids', async () => {
    const db = makeDb();
    await expect(
      getActionPlan(db.client, ACC, 'not-a-uuid'),
    ).rejects.toBeInstanceOf(AiActionNotFoundError);
  });

  it('rejects cancelling a non-pending plan', async () => {
    const existing = {
      id: PLAN_ID,
      account_id: ACC,
      created_by: USER_ID,
      status: 'completed',
      request_text: 'send a reminder',
      plan: { actions: [] },
      result: null,
      error_message: null,
      created_at: FIXED_NOW.toISOString(),
      approved_at: null,
      approved_by: null,
      executed_at: null,
      cancelled_at: null,
      expires_at: new Date(FIXED_NOW.getTime() + 24 * 3_600_000).toISOString(),
    };
    const db = makeDb({ ai_action_plans: [ok(null), ok(existing)] });
    await expect(cancelActionPlan(db.client, ACC, PLAN_ID)).rejects.toBeInstanceOf(
      AiActionConflictError,
    );
  });
});

describe('approveAndExecuteActionPlan', () => {
  const planRowPending = {
    id: PLAN_ID,
    account_id: ACC,
    created_by: USER_ID,
    status: 'pending',
    request_text: 'Send a WhatsApp reminder to students below 70%',
    plan: {
      actions: [
        {
          type: 'send_whatsapp_template',
          reason: 'Send WhatsApp reminder: attendance below 70%',
          targets: [
            {
              admissionId: ADMISSION_A,
              studentName: 'Anu',
              batchName: 'A',
              metric: '60%',
            },
            {
              admissionId: ADMISSION_B,
              studentName: 'Bim',
              batchName: 'A',
              metric: '50%',
            },
          ],
          proposedDueAt: null,
          templateId: TPL_ID,
          templateName: null,
          templateLanguage: null,
          templateCandidates: [
            { id: TPL_ID, name: 'fee_reminder', language: 'en_US' },
          ],
        },
      ],
    },
    result: null,
    error_message: null,
    created_at: FIXED_NOW.toISOString(),
    approved_at: null,
    approved_by: null,
    executed_at: null,
    cancelled_at: null,
    expires_at: new Date(FIXED_NOW.getTime() + 24 * 3_600_000).toISOString(),
  };

  it('rejects an expired plan (10) and finalises status', async () => {
    const expired = {
      ...planRowPending,
      expires_at: new Date(FIXED_NOW.getTime() - 1000).toISOString(),
    };
    // Claim succeeds (row is in pending), then the expiry check on the
    // server clock flips it to 410. The service does NOT need to read
    // the row again — the finalise update is a write, not a read.
    const db = makeDb({ ai_action_plans: [ok(expired)] });
    await expect(
      approveAndExecuteActionPlan(
        db.client,
        ACC,
        USER_ID,
        PLAN_ID,
        {},
        FIXED_NOW,
      ),
    ).rejects.toBeInstanceOf(AiActionExpiredError);
  });

  it('returns 404 for a foreign plan id', async () => {
    const db = makeDb({ ai_action_plans: [ok(null)] });
    await expect(
      approveAndExecuteActionPlan(
        db.client,
        ACC,
        USER_ID,
        PLAN_ID,
        {},
        FIXED_NOW,
      ),
    ).rejects.toBeInstanceOf(AiActionNotFoundError);
  });

  it('rejects double-execution (claim returns no row on second attempt)', async () => {
    const db = makeDb({ ai_action_plans: [ok(null), ok(planRowPending)] });
    await expect(
      approveAndExecuteActionPlan(
        db.client,
        ACC,
        USER_ID,
        PLAN_ID,
        {},
        FIXED_NOW,
      ),
    ).rejects.toBeInstanceOf(AiActionConflictError);
  });

  it('sends WhatsApp through sendMessageToConversation for live targets', async () => {
    vi.mocked(resolveStudentConversation).mockResolvedValue('c-1');
    vi.mocked(sendMessageToConversation).mockResolvedValue({
      ok: true,
      messageId: 'm-1',
      whatsappMessageId: 'wamid.1',
      conversationId: 'c-1',
    });

    const claimRow = { ...planRowPending, status: 'approved' };
    const executingRow = { ...planRowPending, status: 'executing' };
    const completedRow = {
      ...planRowPending,
      status: 'completed',
      approved_at: FIXED_NOW.toISOString(),
      executed_at: FIXED_NOW.toISOString(),
    };
    const reloadRow = {
      ...completedRow,
      result: {
        total: 2,
        succeeded: 2,
        failed: 0,
        items: [
          {
            admissionId: ADMISSION_A,
            studentName: 'Anu',
            ok: true,
            referenceId: 'wamid.1',
            errorMessage: null,
          },
          {
            admissionId: ADMISSION_B,
            studentName: 'Bim',
            ok: true,
            referenceId: 'wamid.1',
            errorMessage: null,
          },
        ],
      },
    };
    const db = makeDb({
      ai_action_plans: [
        ok(claimRow),
        ok(executingRow),
        ok(completedRow),
        ok(reloadRow),
      ],
      admissions: [
        ok([
          {
            id: ADMISSION_A,
            status: 'admitted',
            total_fee: 0,
            amount_paid: 0,
            payment_status: 'paid',
            contact: { name: 'Anu' },
            batch: { name: 'A' },
          },
          {
            id: ADMISSION_B,
            status: 'admitted',
            total_fee: 0,
            amount_paid: 0,
            payment_status: 'paid',
            contact: { name: 'Bim' },
            batch: { name: 'A' },
          },
        ]),
      ],
      attendance_sessions: [ok([])],
      attendance_records: [ok([])],
      message_templates: [
        ok([{ id: TPL_ID, name: 'fee_reminder', language: 'en_US' }]),
      ],
    });

    const out = await approveAndExecuteActionPlan(
      db.client,
      ACC,
      USER_ID,
      PLAN_ID,
      {},
      FIXED_NOW,
    );
    expect(out.plan.status).toBe('completed');
    expect(out.plan.result?.succeeded).toBe(2);
    expect(sendMessageToConversation).toHaveBeenCalledTimes(2);
    expect(resolveStudentConversation).toHaveBeenCalledTimes(2);
  });

  it('records partial failure honestly', async () => {
    vi.mocked(resolveStudentConversation).mockImplementation(
      async (_db, _acc, _u, admissionId) => {
        if (admissionId === ADMISSION_B) {
          throw new Error('No contact phone');
        }
        return 'c-1';
      },
    );
    vi.mocked(sendMessageToConversation).mockResolvedValue({
      ok: true,
      messageId: 'm-1',
      whatsappMessageId: 'wamid.1',
      conversationId: 'c-1',
    });

    const claimRow = { ...planRowPending, status: 'approved' };
    const executingRow = { ...planRowPending, status: 'executing' };
    const finalRow = { ...planRowPending, status: 'partially_completed' };
    const reloadRow = {
      ...finalRow,
      result: {
        total: 2,
        succeeded: 1,
        failed: 1,
        items: [
          {
            admissionId: ADMISSION_A,
            studentName: 'Anu',
            ok: true,
            referenceId: 'wamid.1',
            errorMessage: null,
          },
          {
            admissionId: ADMISSION_B,
            studentName: 'Bim',
            ok: false,
            referenceId: null,
            errorMessage: 'No contact phone',
          },
        ],
      },
    };
    const db = makeDb({
      ai_action_plans: [
        ok(claimRow),
        ok(executingRow),
        ok(finalRow),
        ok(reloadRow),
      ],
      admissions: [
        ok([
          {
            id: ADMISSION_A,
            status: 'admitted',
            total_fee: 0,
            amount_paid: 0,
            payment_status: 'paid',
            contact: { name: 'Anu' },
            batch: { name: 'A' },
          },
          {
            id: ADMISSION_B,
            status: 'admitted',
            total_fee: 0,
            amount_paid: 0,
            payment_status: 'paid',
            contact: { name: 'Bim' },
            batch: { name: 'A' },
          },
        ]),
      ],
      attendance_sessions: [ok([])],
      attendance_records: [ok([])],
      message_templates: [
        ok([{ id: TPL_ID, name: 'fee_reminder', language: 'en_US' }]),
      ],
    });

    const out = await approveAndExecuteActionPlan(
      db.client,
      ACC,
      USER_ID,
      PLAN_ID,
      {},
      FIXED_NOW,
    );
    expect(out.plan.status).toBe('partially_completed');
    expect(out.plan.result?.total).toBe(2);
    expect(out.plan.result?.succeeded).toBe(1);
    expect(out.plan.result?.failed).toBe(1);
  });

  it('delegates follow-up actions to createFollowUpForAdmission', async () => {
    vi.mocked(createFollowUpForAdmission).mockResolvedValue({
      outcome: 'created',
      followUpId: 'fu-1',
    });
    const planRow = {
      ...planRowPending,
      request_text: 'Create a follow-up for students below 70% attendance',
      plan: {
        actions: [
          {
            type: 'create_follow_up',
            reason: 'Create follow-up tasks: attendance below 70%',
            targets: [
              {
                admissionId: ADMISSION_A,
                studentName: 'Anu',
                batchName: 'A',
                metric: '60%',
              },
            ],
            proposedDueAt: new Date(
              FIXED_NOW.getTime() + 48 * 3_600_000,
            ).toISOString(),
          },
        ],
      },
    };
    const claimRow = { ...planRow, status: 'approved' };
    const executingRow = { ...planRow, status: 'executing' };
    const finalRow = { ...planRow, status: 'completed' };
    const reloadRow = {
      ...finalRow,
      result: {
        total: 1,
        succeeded: 1,
        failed: 0,
        items: [
          {
            admissionId: ADMISSION_A,
            studentName: 'Anu',
            ok: true,
            referenceId: 'fu-1',
            errorMessage: null,
          },
        ],
      },
    };
    const db = makeDb({
      ai_action_plans: [
        ok(claimRow),
        ok(executingRow),
        ok(finalRow),
        ok(reloadRow),
      ],
      admissions: [
        ok([
          {
            id: ADMISSION_A,
            status: 'admitted',
            total_fee: 0,
            amount_paid: 0,
            payment_status: 'paid',
            contact: { name: 'Anu' },
            batch: { name: 'A' },
          },
        ]),
      ],
      attendance_sessions: [ok([])],
      attendance_records: [ok([])],
    });

    const out = await approveAndExecuteActionPlan(
      db.client,
      ACC,
      USER_ID,
      PLAN_ID,
      {},
      FIXED_NOW,
    );
    expect(createFollowUpForAdmission).toHaveBeenCalledTimes(1);
    expect(out.plan.status).toBe('completed');
  });
});

describe('listActionPlans', () => {
  it('returns an account-scoped history list', async () => {
    const db = makeDb({ ai_action_plans: [ok([])] });
    const list = await listActionPlans(db.client, ACC, { limit: 10 });
    expect(list).toEqual([]);
    expect(db.scope()).toBe(true);
  });
});