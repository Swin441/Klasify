// ============================================================
// Installment reminder cron wiring tests — Phase 2B Step 3.
//
// The PURE evaluator (./installment-reminder) is REAL in these tests;
// only the execution core (./service runRuleForAdmission) is mocked,
// exactly like the trigger-layer tests. That boundary keeps these
// assertions on the SCHEDULER contract:
//
//   - the IST calendar-date derivation,
//   - which installments reach the evaluator (bounded superset query),
//   - the account-scoped rule → evaluator → execution wiring,
//   - the exact stable dedupe keys handed to the idempotency claim,
//   - fresh-state re-reads narrowing the payment race,
//   - one bad installment never aborting the daily run.
//
// The database is a scripted chain mock that RECORDS every query and
// THROWS on any write attempt — the cron must be SELECT-only.
// ============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const { runRuleForAdmission } = vi.hoisted(() => ({
  runRuleForAdmission: vi.fn(),
}));

// The execution core is the boundary under test — the scheduler must
// feed it, never reimplement it.
vi.mock('./service', () => ({ runRuleForAdmission }));

import { installmentReminderDedupeKey } from './installment-reminder';
import {
  runInstallmentReminderCronStep,
  todayIstDateOnly,
} from './installment-cron';

// ------------------------------------------------------------
// Fixtures
// ------------------------------------------------------------

const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACCOUNT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ADM = '11111111-1111-4111-8111-111111111111';
const ADM_B = '22222222-2222-4222-8222-222222222222';
const INST = '33333333-3333-4333-8333-333333333333';
const INST_2 = '44444444-4444-4444-8444-444444444444';
const AS_OF = '2026-09-07';

/** Unpaid installment due 3 days after AS_OF (threshold-3 boundary). */
function installmentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: INST,
    account_id: ACCOUNT,
    admission_id: ADM,
    installment_number: 1,
    amount: 5000,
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

const CONFIG_OK = { data: { user_id: USER }, error: null };
const CREATED = {
  outcome: 'created' as const,
  followUpId: 'fu-1',
  messageStatus: null,
};

// ------------------------------------------------------------
// Scripted chain mock — records queries, forbids writes
// ------------------------------------------------------------

interface Filter {
  op: string;
  column: string;
  value?: unknown;
}
interface RecordedQuery {
  table: string;
  filters: Filter[];
  terminal: string;
}
interface DbResult {
  data?: unknown;
  error?: { message: string } | null;
}

function makeDb(script: Record<string, DbResult[]> = {}) {
  const queries: RecordedQuery[] = [];

  const build = (table: string) => {
    const filters: Filter[] = [];
    const push =
      (op: string) =>
      (column: string, value?: unknown) => {
        filters.push({ op, column, value });
        return b;
      };
    const finish = (terminal: string) => {
      queries.push({
        table,
        filters: filters.map((f) => ({ ...f })),
        terminal,
      });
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
      // The cron must NEVER write — any attempt fails the test loudly.
      insert: () => {
        throw new Error(`unexpected insert on ${table}`);
      },
      update: () => {
        throw new Error(`unexpected update on ${table}`);
      },
      upsert: () => {
        throw new Error(`unexpected upsert on ${table}`);
      },
      delete: () => {
        throw new Error(`unexpected delete on ${table}`);
      },
      rpc: () => {
        throw new Error(`unexpected rpc on ${table}`);
      },
    };
    b.maybeSingle = () => finish('maybeSingle');
    b.single = () => finish('single');
    (b as { then: unknown }).then = (
      resolve: (v: unknown) => unknown,
      reject: (e: unknown) => unknown,
    ) => finish('await').then(resolve, reject);
    return b;
  };

  return {
    client: { from: build } as unknown as SupabaseClient,
    queries,
  };
}

/** Standard single-account pass: batch → rule → config → fresh read. */
function singlePassScript(row: Record<string, unknown>, fresh: Record<string, unknown>) {
  return {
    fee_installments: [{ data: [row], error: null }, { data: fresh, error: null }],
    automation_rules: [{ data: [enabledRule()], error: null }],
    whatsapp_config: [CONFIG_OK],
  };
}

/** Standard pass for a script object. */
function runStep(db: ReturnType<typeof makeDb>, asOfDate: string = AS_OF) {
  return runInstallmentReminderCronStep(db.client, { asOfDate });
}

beforeEach(() => {
  runRuleForAdmission.mockReset();
  runRuleForAdmission.mockResolvedValue(CREATED);
});

// ------------------------------------------------------------
// Timezone — Asia/Kolkata calendar-date derivation
// ------------------------------------------------------------

describe('todayIstDateOnly — Asia/Kolkata (#Step3)', () => {
  it('returns the IST calendar date for an ordinary instant', () => {
    // 12:00 UTC == 17:30 IST — same calendar day in both.
    expect(todayIstDateOnly(new Date('2026-06-15T12:00:00Z'))).toBe(
      '2026-06-15',
    );
    // Midnight UTC instant: 2026-01-01T00:00:00Z is already 05:30 IST
    // on the same calendar date.
    expect(todayIstDateOnly(new Date('2026-01-01T00:00:00Z'))).toBe(
      '2026-01-01',
    );
  });

  it('rolls to the next IST day exactly at the 18:30 UTC boundary', () => {
    // One second before IST midnight — still 2026-09-07 in India.
    expect(todayIstDateOnly(new Date('2026-09-07T18:29:59Z'))).toBe(
      '2026-09-07',
    );
    // IST midnight — India has moved to 2026-09-08.
    expect(todayIstDateOnly(new Date('2026-09-07T18:30:00Z'))).toBe(
      '2026-09-08',
    );
  });

  it('disagrees with the UTC slice exactly when India is a day ahead', () => {
    // The forbidden pattern `new Date().toISOString().slice(0, 10)`
    // yields 2026-09-07 here, while India (02:00 IST) is already on
    // 2026-09-08. The helper must be IST-correct in that window.
    const now = new Date('2026-09-07T20:30:00Z');
    const utcSlice = now.toISOString().slice(0, 10);
    expect(utcSlice).toBe('2026-09-07');
    expect(todayIstDateOnly(now)).toBe('2026-09-08');
    expect(todayIstDateOnly(now)).not.toBe(utcSlice);
  });

// ------------------------------------------------------------
// Evaluator integration — date-state windows through the cron
// ------------------------------------------------------------

describe('runInstallmentReminderCronStep — evaluator windows (#Step3)', () => {
  it('creates a reminder when due exactly THRESHOLD days out, with the bounded superset scan', async () => {
    const db = makeDb(singlePassScript(installmentRow(), installmentRow()));

    const result = await runStep(db);

    expect(result).toMatchObject({
      ok: true,
      asOfDate: AS_OF,
      accountsEvaluated: 1,
      installmentsEvaluated: 1,
      eligible: 1,
      created: 1,
      failed: 0,
    });

    // The candidate scan is the documented bounded superset: unpaid
    // (status pre-filter) installments due no later than asOf + 99d.
    const scan = db.queries[0];
    expect(scan.table).toBe('fee_installments');
    expect(scan.terminal).toBe('await');
    expect(scan.filters).toEqual(
      expect.arrayContaining([
        { op: 'neq', column: 'status', value: 'paid' },
        { op: 'lte', column: 'due_date', value: '2026-12-15' }, // AS_OF + 99d
      ]),
    );

    expect(runRuleForAdmission).toHaveBeenCalledTimes(1);
    const [dbArg, accountId, userId, input] =
      runRuleForAdmission.mock.calls[0];
    expect(dbArg).toBe(db.client);
    expect(accountId).toBe(ACCOUNT);
    expect(userId).toBe(USER);
    expect(input).toMatchObject({
      ruleKey: 'installment_reminder',
      admissionId: ADM,
      dedupeKey: `installment_reminder:${ACCOUNT}:${ADM}:${INST}:2026-09-07`,
      title: 'Installment payment reminder',
    });
    expect(input.context).toMatchObject({
      installment_id: INST,
      installment_number: 1,
      amount: 5000,
      amount_paid: 0,
      remaining_amount: 5000,
      due_date: '2026-09-10',
      as_of_date: AS_OF,
      days_until_due: 3,
      days_overdue: 0,
      reminder_state: 'due_soon',
      account_id: ACCOUNT,
      admission_id: ADM,
    });
    expect(input.description).toContain('due on 2026-09-10');
  });

  it('creates a due-today reminder (its own date state)', async () => {
    const row = installmentRow({ due_date: AS_OF });
    const db = makeDb(singlePassScript(row, row));

    const result = await runStep(db);

    expect(result).toMatchObject({ eligible: 1, created: 1, skippedNotEligible: 0 });
    expect(runRuleForAdmission.mock.calls[0][3].context).toMatchObject({
      reminder_state: 'due_today',
      days_until_due: 0,
    });
    expect(runRuleForAdmission.mock.calls[0][3].description).toContain(
      'due today',
    );
  });

  it('creates an overdue reminder — old unpaid installments are never expired', async () => {
    // 37 days past due: also proves the scan has NO lower due-date
    // bound, so long-overdue rows still reach the evaluator.
    const row = installmentRow({ due_date: '2026-08-01' });
    const db = makeDb(singlePassScript(row, row));

    const result = await runStep(db);

    expect(result).toMatchObject({ eligible: 1, created: 1 });
    expect(runRuleForAdmission.mock.calls[0][3].context).toMatchObject({
      reminder_state: 'overdue',
      days_until_due: -37,
      days_overdue: 37,
    });
  });

  it('skips installments more than threshold days out (evaluator verdict)', async () => {
    // 13 days out: inside the 99-day scan horizon, outside the
    // account's threshold-3 window — the EVALUATOR, not the cron,
    // decides this.
    const row = installmentRow({ due_date: '2026-09-20' });
    const db = makeDb(singlePassScript(row, row));

    const result = await runStep(db);

    expect(result).toMatchObject({
      installmentsEvaluated: 1,
      eligible: 0,
      skippedNotEligible: 1,
      created: 0,
    });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('skips a fully paid installment (remaining <= 0)', async () => {
    const batchRow = installmentRow();
    const paid = installmentRow({ amount_paid: 5000, status: 'paid' });
    const db = makeDb(singlePassScript(batchRow, paid));

    const result = await runStep(db);

    expect(result).toMatchObject({
      installmentsEvaluated: 1,
      eligible: 0,
      skippedPaid: 1,
      created: 0,
    });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('keeps a partially paid installment eligible with the true remaining amount', async () => {
    const row = installmentRow({ amount_paid: 2000, status: 'partial' });
    const db = makeDb(singlePassScript(row, row));

    const result = await runStep(db);

    expect(result).toMatchObject({ eligible: 1, created: 1, skippedPaid: 0 });
    expect(runRuleForAdmission.mock.calls[0][3].context).toMatchObject({
      amount_paid: 2000,
      remaining_amount: 3000,
      reminder_state: 'due_soon',
    });
  });
});

});


// ------------------------------------------------------------
// Rule configuration
// ------------------------------------------------------------

describe('runInstallmentReminderCronStep — rule configuration (#Step3)', () => {
  it('skips the account when the installment_reminder rule is disabled', async () => {
    const db = makeDb({
      fee_installments: [
        { data: [installmentRow()], error: null },
        { data: installmentRow(), error: null },
      ],
      automation_rules: [{ data: [enabledRule({ enabled: false })], error: null }],
      whatsapp_config: [CONFIG_OK],
    });

    const result = await runStep(db);

    expect(result).toMatchObject({
      accountsEvaluated: 0,
      installmentsEvaluated: 0,
      skippedDisabled: 1,
      created: 0,
    });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('skips the account safely when no rule exists (never seeds settings)', async () => {
    const db = makeDb({
      fee_installments: [
        { data: [installmentRow()], error: null },
        { data: installmentRow(), error: null },
      ],
      automation_rules: [{ data: [], error: null }],
      whatsapp_config: [CONFIG_OK],
    });

    const result = await runStep(db);

    expect(result).toMatchObject({
      accountsEvaluated: 0,
      installmentsEvaluated: 0,
      skippedNoRule: 1,
      created: 0,
    });
    // Only the scan and the rules lookup ran — nothing else.
    expect(db.queries.map((q) => q.table)).toEqual([
      'fee_installments',
      'automation_rules',
    ]);
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('widens the window when the account configures a larger threshold', async () => {
    // threshold 5: due in 4 days becomes eligible (it would NOT be
    // with the default 3) — the rule's threshold reaches the evaluator.
    const row = installmentRow({ due_date: '2026-09-11' });
    const db = makeDb({
      fee_installments: [{ data: [row], error: null }, { data: row, error: null }],
      automation_rules: [{ data: [enabledRule({ threshold: 5 })], error: null }],
      whatsapp_config: [CONFIG_OK],
    });

    const result = await runStep(db);

    expect(result).toMatchObject({ eligible: 1, created: 1 });
    expect(runRuleForAdmission.mock.calls[0][3].context).toMatchObject({
      days_until_due: 4,
      reminder_state: 'due_soon',
    });
  });

  it('narrows the window when the account configures a smaller threshold', async () => {
    // threshold 1: due in 2 days is already outside the window.
    const row = installmentRow({ due_date: '2026-09-09' });
    const db = makeDb({
      fee_installments: [{ data: [row], error: null }, { data: row, error: null }],
      automation_rules: [{ data: [enabledRule({ threshold: 1 })], error: null }],
      whatsapp_config: [CONFIG_OK],
    });

    const result = await runStep(db);

    expect(result).toMatchObject({ eligible: 0, skippedNotEligible: 1 });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('skips the account when the rule has no usable threshold', async () => {
    const db = makeDb({
      fee_installments: [
        { data: [installmentRow()], error: null },
        { data: installmentRow(), error: null },
      ],
      automation_rules: [{ data: [enabledRule({ threshold: null })], error: null }],
      whatsapp_config: [CONFIG_OK],
    });

    const result = await runStep(db);

    expect(result).toMatchObject({
      accountsEvaluated: 0,
      skippedDisabled: 1,
      created: 0,
    });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });
});


// ------------------------------------------------------------
// Multi-tenancy
// ------------------------------------------------------------

describe('runInstallmentReminderCronStep — multi-tenancy (#Step3)', () => {
  it('never processes another account\'s installments', async () => {
    // Two accounts in the batch; only Account A has a rule. B must be
    // skipped whole — no rule read for it, no execution, no contact.
    const rowA = installmentRow(); // Account A
    const rowB = installmentRow({
      id: INST_2,
      account_id: ACCOUNT_B,
      admission_id: ADM_B,
    });
    const db = makeDb({
      fee_installments: [
        { data: [rowA, rowB], error: null }, // batch (both tenants)
        { data: rowA, error: null }, // fresh read — A only
      ],
      automation_rules: [{ data: [enabledRule()], error: null }],
      whatsapp_config: [CONFIG_OK],
    });

    const result = await runStep(db);

    expect(result).toMatchObject({
      accountsEvaluated: 1,
      created: 1,
      skippedNoRule: 1,
    });
    expect(runRuleForAdmission).toHaveBeenCalledTimes(1);
    const [dbArg, accountId, , input] = runRuleForAdmission.mock.calls[0];
    expect(dbArg).toBe(db.client);
    expect(accountId).toBe(ACCOUNT);
    expect(input.admissionId).toBe(ADM);
    expect(JSON.stringify(runRuleForAdmission.mock.calls)).not.toContain(
      ACCOUNT_B,
    );
  });

  it('never applies another account\'s rule (thresholds stay tenant-local)', async () => {
    // A: threshold 1 — its 5-days-out installment is NOT eligible.
    // B: threshold 99 — the SAME due date IS eligible under B's OWN rule.
    const due = '2026-09-12';
    const rowA = installmentRow({ due_date: due });
    const rowB = installmentRow({
      id: INST_2,
      account_id: ACCOUNT_B,
      admission_id: ADM_B,
      due_date: due,
    });
    const db = makeDb({
      fee_installments: [
        { data: [rowA, rowB], error: null },
        { data: rowA, error: null }, // fresh A
        { data: rowB, error: null }, // fresh B
      ],
      automation_rules: [
        {
          data: [
            enabledRule({ threshold: 1 }),
            enabledRule({
              id: 'rule-b',
              account_id: ACCOUNT_B,
              threshold: 99,
            }),
          ],
          error: null,
        },
      ],
      whatsapp_config: [CONFIG_OK, CONFIG_OK],
    });

    const result = await runStep(db);

    expect(result).toMatchObject({
      accountsEvaluated: 2,
      installmentsEvaluated: 2,
      eligible: 1,
      created: 1,
      skippedNotEligible: 1,
    });
    // The single execution belongs to B, with B's own admission and a
    // key derived from B's tenant scope — A's threshold-1 rule never
    // touches B's installment and vice versa.
    expect(runRuleForAdmission).toHaveBeenCalledTimes(1);
    const [dbArg, accountId, , input] = runRuleForAdmission.mock.calls[0];
    expect(dbArg).toBe(db.client);
    expect(accountId).toBe(ACCOUNT_B);
    expect(input.admissionId).toBe(ADM_B);
    expect(input.dedupeKey).toBe(
      installmentReminderDedupeKey(ACCOUNT_B, ADM_B, INST_2, AS_OF),
    );
    expect(input.context).toMatchObject({
      reminder_state: 'due_soon',
      days_until_due: 5,
    });
  });
});


// ------------------------------------------------------------
// Idempotency — the dedupe window is one IST calendar day
// ------------------------------------------------------------

describe('runInstallmentReminderCronStep — idempotency (#Step3)', () => {
  it('two same-day invocations produce ONE execution/follow-up via the existing claim', async () => {
    // Two identical cron hits on the same IST day. The mocked core
    // emulates the automation_executions UNIQUE(account_id, dedupe_key)
    // claim: the first invocation wins ('created'), the replay loses
    // the atomic insert race ('duplicate') — exactly what the real
    // runRuleForAdmission guarantees at the database level.
    const script = () => singlePassScript(installmentRow(), installmentRow());
    const firstDb = makeDb(script());
    const secondDb = makeDb(script());
    runRuleForAdmission
      .mockResolvedValueOnce(CREATED)
      .mockResolvedValueOnce({ outcome: 'duplicate' });

    const first = await runStep(firstDb);
    const second = await runStep(secondDb);

    expect(first).toMatchObject({ created: 1, deduplicated: 0 });
    expect(second).toMatchObject({ created: 0, deduplicated: 1 });

    // Both invocations handed the core the SAME deterministic key —
    // the unique constraint therefore allows exactly one execution row
    // and one follow-up for this installment on this date.
    expect(runRuleForAdmission).toHaveBeenCalledTimes(2);
    const key1 = runRuleForAdmission.mock.calls[0][3].dedupeKey;
    const key2 = runRuleForAdmission.mock.calls[1][3].dedupeKey;
    expect(key1).toBe(key2);
    expect(key1).toBe(
      installmentReminderDedupeKey(ACCOUNT, ADM, INST, AS_OF),
    );
  });

  it('derives a fresh dedupe window on a different IST date', async () => {
    const db1 = makeDb(singlePassScript(installmentRow(), installmentRow()));
    const db2 = makeDb(singlePassScript(installmentRow(), installmentRow()));

    const result1 = await runStep(db1, '2026-09-07');
    const result2 = await runStep(db2, '2026-09-08');

    expect(result1.created).toBe(1);
    expect(result2.created).toBe(1);
    const key1 = runRuleForAdmission.mock.calls[0][3].dedupeKey;
    const key2 = runRuleForAdmission.mock.calls[1][3].dedupeKey;
    expect(key1).toBe(
      installmentReminderDedupeKey(ACCOUNT, ADM, INST, '2026-09-07'),
    );
    expect(key2).toBe(
      installmentReminderDedupeKey(ACCOUNT, ADM, INST, '2026-09-08'),
    );
    expect(key1).not.toBe(key2);
    expect(result2.asOfDate).toBe('2026-09-08');
  });

  it('differentiates installments inside the dedupe key', async () => {
    const row1 = installmentRow(); // due 2026-09-10
    const row2 = installmentRow({
      id: INST_2,
      installment_number: 2,
      due_date: '2026-09-10',
    });
    const db = makeDb({
      fee_installments: [
        { data: [row1, row2], error: null },
        { data: row1, error: null },
        { data: row2, error: null },
      ],
      automation_rules: [{ data: [enabledRule()], error: null }],
      whatsapp_config: [CONFIG_OK],
    });

    const result = await runStep(db);

    expect(result).toMatchObject({ eligible: 2, created: 2 });
    const key1 = runRuleForAdmission.mock.calls[0][3].dedupeKey;
    const key2 = runRuleForAdmission.mock.calls[1][3].dedupeKey;
    expect(key1).toBe(installmentReminderDedupeKey(ACCOUNT, ADM, INST, AS_OF));
    expect(key2).toBe(
      installmentReminderDedupeKey(ACCOUNT, ADM, INST_2, AS_OF),
    );
    expect(key1).not.toBe(key2);
  });
});


// ------------------------------------------------------------
// Payment race / fresh state
// ------------------------------------------------------------

describe('runInstallmentReminderCronStep — payment race (#Step3)', () => {
  it('re-reads fresh state and stands down when the installment just became fully paid', async () => {
    // Scan sees an unpaid row; by the time of the authoritative re-read
    // the payment has committed. The evaluator re-runs on the FRESH
    // state — no reminder is created.
    const batchRow = installmentRow();
    const paidNow = installmentRow({ amount_paid: 5000, status: 'paid' });
    const db = makeDb(singlePassScript(batchRow, paidNow));

    const result = await runStep(db);

    expect(result).toMatchObject({
      installmentsEvaluated: 1,
      eligible: 0,
      skippedPaid: 1,
      created: 0,
    });
    expect(runRuleForAdmission).not.toHaveBeenCalled();

    // The fresh read really is an account-scoped, per-installment
    // authoritative SELECT (not a cached batch row).
    const freshRead = db.queries.find(
      (q) => q.table === 'fee_installments' && q.terminal === 'maybeSingle',
    );
    expect(freshRead).toBeDefined();
    expect(freshRead!.filters).toEqual(
      expect.arrayContaining([
        { op: 'eq', column: 'account_id', value: ACCOUNT },
        { op: 'eq', column: 'id', value: INST },
      ]),
    );
  });
});

// ------------------------------------------------------------
// Failure isolation
// ------------------------------------------------------------

describe('runInstallmentReminderCronStep — failure isolation (#Step3)', () => {
  it('continues processing later installments after an execution failure', async () => {
    const row1 = installmentRow(); // fails
    const row2 = installmentRow({
      id: INST_2,
      installment_number: 2,
      due_date: '2026-09-10',
    }); // succeeds
    const db = makeDb({
      fee_installments: [
        { data: [row1, row2], error: null },
        { data: row1, error: null },
        { data: row2, error: null },
      ],
      automation_rules: [{ data: [enabledRule()], error: null }],
      whatsapp_config: [CONFIG_OK],
    });
    runRuleForAdmission
      .mockRejectedValueOnce(new Error('execution core exploded'))
      .mockResolvedValueOnce(CREATED);

    const result = await runStep(db);

    expect(result).toMatchObject({ eligible: 2, failed: 1, created: 1 });
    expect(runRuleForAdmission).toHaveBeenCalledTimes(2);
  });

  it('continues processing later installments after one installment has unusable data', async () => {
    // A malformed due_date makes the pure evaluator throw (its
    // validation contract) — the run must record the failure and move
    // on, never abort the daily pass.
    const row1 = installmentRow({ due_date: 'not-a-date' });
    const row2 = installmentRow({
      id: INST_2,
      installment_number: 2,
      due_date: '2026-09-10',
    });
    const db = makeDb({
      fee_installments: [
        { data: [row1, row2], error: null },
        { data: row1, error: null }, // fresh read: malformed
        { data: row2, error: null },
      ],
      automation_rules: [{ data: [enabledRule()], error: null }],
      whatsapp_config: [CONFIG_OK],
    });

    const result = await runStep(db);

    expect(result).toMatchObject({
      installmentsEvaluated: 2,
      failed: 1,
      created: 1,
    });
    expect(runRuleForAdmission).toHaveBeenCalledTimes(1);
    expect(runRuleForAdmission.mock.calls[0][3].dedupeKey).toContain(INST_2);
  });
});

// ------------------------------------------------------------
// Accounting safety + empty day
// ------------------------------------------------------------

describe('runInstallmentReminderCronStep — accounting safety (#Step3)', () => {
  it('issues only SELECT queries — never writes any table', async () => {
    const db = makeDb(singlePassScript(installmentRow(), installmentRow()));

    await runStep(db);

    for (const q of db.queries) {
      expect(['await', 'maybeSingle', 'single']).toContain(q.terminal);
      expect([
        'fee_installments',
        'automation_rules',
        'whatsapp_config',
        'accounts',
      ]).toContain(q.table);
    }
    // (The mock throws on insert/update/upsert/delete/rpc, so any
    // write attempt would already have failed this test.)
  });

  it('returns a zeroed summary when no installment is a candidate', async () => {
    const db = makeDb({ fee_installments: [{ data: [], error: null }] });

    const result = await runStep(db);

    expect(result).toEqual({
      ok: true,
      asOfDate: AS_OF,
      accountsEvaluated: 0,
      installmentsEvaluated: 0,
      eligible: 0,
      created: 0,
      deduplicated: 0,
      openFollowUps: 0,
      skippedPaid: 0,
      skippedNotEligible: 0,
      skippedNoRule: 0,
      skippedDisabled: 0,
      failed: 0,
    });
    // The scan is the only query — no rules read for zero candidates.
    expect(db.queries.map((q) => q.table)).toEqual(['fee_installments']);
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('reuses an open follow-up instead of stacking a duplicate queue item', async () => {
    const db = makeDb(singlePassScript(installmentRow(), installmentRow()));
    runRuleForAdmission.mockResolvedValueOnce({
      outcome: 'open_follow_up',
      followUpId: 'fu-open',
    });

    const result = await runStep(db);

    expect(result).toMatchObject({ eligible: 1, openFollowUps: 1, created: 0 });
  });
});

