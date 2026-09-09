// ============================================================
// Installment reminder payment-event trigger tests — Phase 2B Step 5.
// PURE evaluator is REAL; execution core is mocked. DB is SELECT-only.
// ============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const { runRuleForAdmission } = vi.hoisted(() => ({
  runRuleForAdmission: vi.fn(),
}));

vi.mock('./service', () => ({ runRuleForAdmission }));

import { installmentReminderDedupeKey } from './installment-reminder';
import {
  evaluateInstallmentRemindersOnPayment,
  todayIstDateOnly,
} from './installment-cron';

const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ADM = '11111111-1111-4111-8111-111111111111';
const INST = '33333333-3333-4333-8333-333333333333';
const INST_2 = '44444444-4444-4444-8444-444444444444';
const AS_OF = '2026-09-07';

function installmentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: INST,
    account_id: ACCOUNT,
    admission_id: ADM,
    installment_number: 1,
    amount: 10000,
    due_date: '2026-09-10',
    amount_paid: 0,
    status: 'pending',
    ...overrides,
  };
}

function enabledRule(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rule-a',
    account_id: ACCOUNT,
    rule_key: 'installment_reminder',
    name: 'Installment payment reminder',
    enabled: true,
    threshold: 3,
    template_id: null,
    ...overrides,
  };
}

const CREATED = { outcome: 'created' as const, followUpId: 'fu-1', messageStatus: null };

interface Filter { op: string; column: string; value?: unknown }
interface RecordedQuery { table: string; filters: Filter[]; terminal: string }
interface DbResult { data?: unknown; error?: { message: string } | null }

function makeDb(script: Record<string, DbResult[]> = {}) {
  const queries: RecordedQuery[] = [];
  const build = (table: string) => {
    const filters: Filter[] = [];
    const push = (op: string) => (column: string, value?: unknown) => {
      filters.push({ op, column, value });
      return b;
    };
    const finish = (terminal: string) => {
      queries.push({ table, filters: filters.map((f) => ({ ...f })), terminal });
      const next = script[table]?.shift();
      return Promise.resolve(next ?? { data: null, error: null });
    };
    const b: Record<string, unknown> = {
      select: () => b,
      eq: push('eq'),
      neq: push('neq'),
      lte: push('lte'),
      in: push('in'),
      order: () => b,
      limit: () => b,
      insert: () => { throw new Error(`unexpected insert on ${table}`); },
      update: () => { throw new Error(`unexpected update on ${table}`); },
      upsert: () => { throw new Error(`unexpected upsert on ${table}`); },
      delete: () => { throw new Error(`unexpected delete on ${table}`); },
      rpc: () => { throw new Error(`unexpected rpc on ${table}`); },
    };
    b.maybeSingle = () => finish('maybeSingle');
    b.single = () => finish('single');
    (b as { then: unknown }).then = (
      resolve: (v: unknown) => unknown,
      reject: (e: unknown) => unknown,
    ) => finish('await').then(resolve, reject);
    return b;
  };
  return { client: { from: build } as unknown as SupabaseClient, queries };
}

function triggerScript(
  freshRows: (Record<string, unknown> | null)[],
  rule: Record<string, unknown> | null = enabledRule(),
) {
  return {
    automation_rules: [{ data: rule ? [rule] : [], error: null }],
    fee_installments: freshRows.map((r) => ({ data: r, error: null })),
  };
}

function runTrigger(db: ReturnType<typeof makeDb>, ids: string[], asOfDate = AS_OF) {
  return evaluateInstallmentRemindersOnPayment(db.client, ACCOUNT, USER, ADM, ids, { asOfDate });
}

beforeEach(() => {
  runRuleForAdmission.mockReset();
  runRuleForAdmission.mockResolvedValue(CREATED);
});

// ------------------------------------------------------------
// Installment payment path — fresh state, multi-allocation, rules
// ------------------------------------------------------------

describe('payment trigger — installment payment path (#Step5)', () => {
  it('full payment: evaluator sees remaining 0, no reminder', async () => {
    const paid = installmentRow({ amount_paid: 10000, status: 'paid' });
    const db = makeDb(triggerScript([paid]));
    const result = await runTrigger(db, [INST]);
    expect(result).toMatchObject({
      ok: true, asOfDate: AS_OF, accountsEvaluated: 1,
      installmentsEvaluated: 1, eligible: 0, skippedPaid: 1, created: 0,
    });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('partial payment: fresh amount_paid used, eligible reminder created', async () => {
    const partial = installmentRow({ amount_paid: 3000, status: 'partial' });
    const db = makeDb(triggerScript([partial]));
    const result = await runTrigger(db, [INST]);
    expect(result).toMatchObject({ eligible: 1, created: 1, skippedPaid: 0 });
    expect(runRuleForAdmission.mock.calls[0][3].context).toMatchObject({
      amount_paid: 3000, remaining_amount: 7000, reminder_state: 'due_soon',
    });
  });

  it('evaluates each affected installment independently', async () => {
    const row1 = installmentRow({ amount_paid: 3000, status: 'partial' });
    const row2 = installmentRow({
      id: INST_2, installment_number: 2, amount_paid: 10000, status: 'paid',
    });
    const db = makeDb(triggerScript([row1, row2]));
    const result = await runTrigger(db, [INST, INST_2]);
    expect(result).toMatchObject({
      installmentsEvaluated: 2, eligible: 1, created: 1, skippedPaid: 1,
    });
    expect(runRuleForAdmission).toHaveBeenCalledTimes(1);
    expect(runRuleForAdmission.mock.calls[0][3].dedupeKey).toContain(INST);
  });

  it('only affected ids are re-read (unrelated installments untouched)', async () => {
    const row = installmentRow({ amount_paid: 1000, status: 'partial' });
    const db = makeDb(triggerScript([row]));
    await runTrigger(db, [INST]);
    const freshReads = db.queries.filter(
      (q) => q.table === 'fee_installments' && q.terminal === 'maybeSingle',
    );
    expect(freshReads).toHaveLength(1);
    expect(freshReads[0].filters).toEqual(expect.arrayContaining([
      { op: 'eq', column: 'account_id', value: ACCOUNT },
      { op: 'eq', column: 'id', value: INST },
    ]));
  });

  it('payment on overdue installment evaluates to overdue and may create', async () => {
    const overdue = installmentRow({
      due_date: '2026-09-01', amount_paid: 1000, status: 'partial',
    });
    const db = makeDb(triggerScript([overdue]));
    const result = await runTrigger(db, [INST]);
    expect(result).toMatchObject({ eligible: 1, created: 1 });
    expect(runRuleForAdmission.mock.calls[0][3].context).toMatchObject({
      reminder_state: 'overdue', days_overdue: 6,
    });
  });

  it('uses the account own threshold (wider window)', async () => {
    const row = installmentRow({ due_date: '2026-09-11' });
    const db = makeDb(triggerScript([row], enabledRule({ threshold: 5 })));
    const result = await runTrigger(db, [INST]);
    expect(result).toMatchObject({ eligible: 1, created: 1 });
  });

  it('disabled rule skips safely', async () => {
    const db = makeDb(triggerScript([], enabledRule({ enabled: false })));
    const result = await runTrigger(db, [INST]);
    expect(result).toMatchObject({
      skippedDisabled: 1, installmentsEvaluated: 0, created: 0,
    });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('missing rule skips safely (never seeds settings)', async () => {
    const db = makeDb(triggerScript([], null));
    const result = await runTrigger(db, [INST]);
    expect(result).toMatchObject({ skippedNoRule: 1, created: 0 });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
    expect(db.queries.map((q) => q.table)).toEqual(['automation_rules']);
  });

  it('invalid threshold skips safely', async () => {
    const db = makeDb(triggerScript([], enabledRule({ threshold: null })));
    const result = await runTrigger(db, [INST]);
    expect(result).toMatchObject({ skippedDisabled: 1, created: 0 });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('uses current IST date when no asOfDate override is given', async () => {
    const now = new Date('2026-09-07T20:30:00Z'); // 02:00 IST next day
    const row = installmentRow({ amount_paid: 500, status: 'partial' });
    const db = makeDb(triggerScript([row]));
    const result = await evaluateInstallmentRemindersOnPayment(
      db.client, ACCOUNT, USER, ADM, [INST], { now },
    );
    expect(result.asOfDate).toBe('2026-09-08');
    expect(result.asOfDate).toBe(todayIstDateOnly(now));
    expect(result.asOfDate).not.toBe(now.toISOString().slice(0, 10));
  });
});

// Dedupe — cron/payment convergence on the same key
describe('payment trigger — dedupe (#Step5)', () => {
  it('uses the exact cron dedupe key (same-day cron + payment converge)', async () => {
    const row = installmentRow({ amount_paid: 1000, status: 'partial' });
    const db = makeDb(triggerScript([row]));
    await runTrigger(db, [INST]);
    const expected = installmentReminderDedupeKey(ACCOUNT, ADM, INST, AS_OF);
    expect(runRuleForAdmission.mock.calls[0][3].dedupeKey).toBe(expected);
    expect(expected).toBe(`installment_reminder:${ACCOUNT}:${ADM}:${INST}:${AS_OF}`);
  });
  it('lost dedupe claim counts as deduplicated', async () => {
    const row = installmentRow({ amount_paid: 1000, status: 'partial' });
    const db = makeDb(triggerScript([row]));
    runRuleForAdmission.mockResolvedValueOnce({ outcome: 'duplicate' });
    const result = await runTrigger(db, [INST]);
    expect(result).toMatchObject({ eligible: 1, deduplicated: 1, created: 0 });
  });
  it('next calendar day gets a new dedupe key', async () => {
    expect(installmentReminderDedupeKey(ACCOUNT, ADM, INST, '2026-09-07')).not.toBe(
      installmentReminderDedupeKey(ACCOUNT, ADM, INST, '2026-09-08'),
    );
  });
  it('different installments same day get separate dedupe keys', async () => {
    expect(installmentReminderDedupeKey(ACCOUNT, ADM, INST, AS_OF)).not.toBe(
      installmentReminderDedupeKey(ACCOUNT, ADM, INST_2, AS_OF),
    );
  });
  it('open follow-up reuse instead of stacking duplicates', async () => {
    const row = installmentRow({ amount_paid: 1000, status: 'partial' });
    const db = makeDb(triggerScript([row]));
    runRuleForAdmission.mockResolvedValueOnce({ outcome: 'open_follow_up', followUpId: 'fu-open' });
    const result = await runTrigger(db, [INST]);
    expect(result).toMatchObject({ eligible: 1, openFollowUps: 1, created: 0 });
  });
});

// ------------------------------------------------------------
// Accounting safety — automation can never roll back payment
// ------------------------------------------------------------

describe('payment trigger — accounting safety (#Step5)', () => {
  it('execution-core throw is isolated: counted, helper still returns ok', async () => {
    const row1 = installmentRow({ amount_paid: 1000, status: 'partial' });
    const row2 = installmentRow({ id: INST_2, installment_number: 2, amount_paid: 500, status: 'partial' });
    const db = makeDb(triggerScript([row1, row2]));
    runRuleForAdmission
      .mockRejectedValueOnce(new Error('execution core exploded'))
      .mockResolvedValueOnce(CREATED);
    const result = await runTrigger(db, [INST, INST_2]);
    expect(result).toMatchObject({ ok: true, eligible: 2, failed: 1, created: 1 });
    expect(runRuleForAdmission).toHaveBeenCalledTimes(2);
  });

  it('malformed row fails that installment only', async () => {
    const bad = installmentRow({ due_date: 'not-a-date' });
    const good = installmentRow({ id: INST_2, installment_number: 2, amount_paid: 500, status: 'partial' });
    const db = makeDb(triggerScript([bad, good]));
    const result = await runTrigger(db, [INST, INST_2]);
    expect(result).toMatchObject({ installmentsEvaluated: 2, failed: 1, created: 1 });
    expect(runRuleForAdmission.mock.calls[0][3].dedupeKey).toContain(INST_2);
  });

  it('fresh-read DB error isolated per installment', async () => {
    const good = installmentRow({ id: INST_2, installment_number: 2, amount_paid: 500, status: 'partial' });
    const db = makeDb({
      automation_rules: [{ data: [enabledRule()], error: null }],
      fee_installments: [
        { data: null, error: { message: 'boom' } },
        { data: good, error: null },
      ],
    });
    const result = await runTrigger(db, [INST, INST_2]);
    expect(result).toMatchObject({ failed: 1, created: 1 });
  });

  it('deleted installment between payment and eval is a safe no-op', async () => {
    const db = makeDb(triggerScript([null]));
    const result = await runTrigger(db, [INST]);
    expect(result).toMatchObject({ ok: true, installmentsEvaluated: 0, created: 0, failed: 0 });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('empty affected list returns zeroed summary with zero queries', async () => {
    const db = makeDb({});
    const result = await runTrigger(db, []);
    expect(result.ok).toBe(true);
    expect(result.installmentsEvaluated).toBe(0);
    expect(result.accountsEvaluated).toBe(0);
    expect(db.queries).toHaveLength(0);
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });
});


describe('payment trigger — tenancy and fresh state (#Step5)', () => {
  it('rule lookup scoped to the payment account', async () => {
    const row = installmentRow({ amount_paid: 500, status: 'partial' });
    const db = makeDb(triggerScript([row]));
    await runTrigger(db, [INST]);
    const ruleQuery = db.queries.find((q) => q.table === 'automation_rules');
    expect(ruleQuery!.filters).toEqual(expect.arrayContaining([
      { op: 'eq', column: 'account_id', value: ACCOUNT },
      { op: 'eq', column: 'rule_key', value: 'installment_reminder' },
    ]));
  });

  it('reads FRESH post-payment state, not stale request values', async () => {
    const freshPaid = installmentRow({ amount_paid: 10000, status: 'paid' });
    const db = makeDb(triggerScript([freshPaid]));
    const result = await runTrigger(db, [INST]);
    expect(result).toMatchObject({ skippedPaid: 1, created: 0 });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('SELECT-only: never writes accounting tables', async () => {
    const row = installmentRow({ amount_paid: 500, status: 'partial' });
    const db = makeDb(triggerScript([row]));
    await runTrigger(db, [INST]);
    for (const q of db.queries) {
      expect(['await', 'maybeSingle', 'single']).toContain(q.terminal);
      expect(['automation_rules', 'fee_installments']).toContain(q.table);
    }
  });

  it('other-tenant installment misses the scoped fresh read (no execution)', async () => {
    const db = makeDb(triggerScript([null]));
    const result = await runTrigger(db, [INST]);
    expect(result).toMatchObject({ created: 0, failed: 0 });
    const freshRead = db.queries.find(
      (q) => q.table === 'fee_installments' && q.terminal === 'maybeSingle',
    );
    expect(freshRead!.filters).toEqual(expect.arrayContaining([
      { op: 'eq', column: 'account_id', value: ACCOUNT },
      { op: 'eq', column: 'id', value: INST },
    ]));
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('partial payment uses authoritative post-payment amount_paid', async () => {
    const fresh = installmentRow({ amount_paid: 7000, status: 'partial' });
    const db = makeDb(triggerScript([fresh]));
    await runTrigger(db, [INST]);
    expect(runRuleForAdmission.mock.calls[0][3].context).toMatchObject({
      amount_paid: 7000, remaining_amount: 3000,
    });
  });
});
