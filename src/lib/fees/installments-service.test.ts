// ============================================================
// Unit tests for src/lib/fees/installments-service.ts.
//
// Uses the same hand-rolled Supabase query-builder mock style as
// src/lib/fees/service.test.ts, extended for installment operations.
// ============================================================

import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  InstallmentsConflictError,
  InstallmentsNotFoundError,
  InstallmentsValidationError,
  createInstallmentPlan,
  getInstallmentPlan,
  recordInstallmentPayment,
  suggestInstallmentAllocation,
} from './installments-service';

type QueryResult = {
  data: unknown;
  error: { message: string } | null;
  count?: number;
};

const ok = (data: unknown, count?: number): QueryResult => ({
  data,
  error: null,
  ...(count === undefined ? {} : { count }),
});

const err = (message: string): QueryResult => ({
  data: null,
  error: { message },
});

interface RpcCall {
  fn: string;
  args: Record<string, unknown>;
}

function makeDb(
  tables: Record<string, QueryResult | QueryResult[]>,
  rpcResults: QueryResult[] = [],
): SupabaseClient {
  const queues = new Map<string, QueryResult[]>();
  for (const [table, cfg] of Object.entries(tables)) {
    queues.set(table, Array.isArray(cfg) ? [...cfg] : [cfg]);
  }
  const rpcQueue = [...rpcResults];
  const rpcCalls: RpcCall[] = [];

  const next = (table: string): QueryResult => {
    const queue = queues.get(table) ?? [];
    return queue.length > 0 ? (queue.shift() as QueryResult) : ok(null);
  };

  interface FakeBuilder {
    from: (t: string) => FakeBuilder;
    select: () => FakeBuilder;
    eq: () => FakeBuilder;
    order: () => FakeBuilder;
    limit: () => FakeBuilder;
    insert: () => FakeBuilder;
    maybeSingle: () => Promise<QueryResult>;
    single: () => Promise<QueryResult>;
    then: (
      resolve: (value: QueryResult) => unknown,
      reject?: (reason: unknown) => unknown,
    ) => Promise<unknown>;
  }

  function builder(table: string): FakeBuilder {
    const b = {
      from: (t: string) => builder(t),
      select: () => builder(table),
      eq: () => builder(table),
      order: () => builder(table),
      limit: () => builder(table),
      insert: () => builder(table),
      maybeSingle: () => Promise.resolve(next(table)),
      single: () => Promise.resolve(next(table)),
    };
    return Object.assign(b as object, {
      then: (
        resolve: (value: QueryResult) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => Promise.resolve(next(table)).then(resolve, reject),
    }) as FakeBuilder;
  }

  const client = {
    from: (t: string) => builder(t),
    rpc: (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      const result = rpcQueue.shift() ?? ok(null);
      return Promise.resolve(result);
    },
  };

  Object.defineProperty(client, 'rpcCalls', {
    get: () => rpcCalls,
  });

  return client as unknown as SupabaseClient;
}

function rpcCallsOf(db: SupabaseClient): RpcCall[] {
  return (db as unknown as { rpcCalls: RpcCall[] }).rpcCalls;
}

const ACCOUNT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ADMISSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const INST_1_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const INST_2_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const INST_3_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
describe('getInstallmentPlan', () => {
  it('returns the installment plan with remaining balances', async () => {
    const db = makeDb({
      admissions: ok({
        id: ADMISSION_ID,
        status: 'admitted',
        total_fee: '120000.00',
        amount_paid: '20000.00',
        payment_status: 'partial',
        contact: { name: 'Student' },
      }),
      fee_installments: ok([
        {
          id: INST_1_ID,
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          installment_number: 1,
          amount: '40000.00',
          due_date: '2026-09-15',
          amount_paid: '20000.00',
          status: 'partial',
        },
        {
          id: INST_2_ID,
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          installment_number: 2,
          amount: '40000.00',
          due_date: '2026-12-15',
          amount_paid: '0.00',
          status: 'pending',
        },
      ]),
    });

    const plan = await getInstallmentPlan(db, ACCOUNT_ID, ADMISSION_ID);

    expect(plan.total_fee).toBe(120000);
    expect(plan.total_paid).toBe(20000);
    expect(plan.outstanding).toBe(100000);
    expect(plan.installments).toHaveLength(2);
    expect(plan.installments[0].remaining).toBe(20000);
    expect(plan.installments[1].remaining).toBe(40000);
    expect(plan.unallocated_paid).toBe(0);
  });

  it('calculates unallocated paid amount correctly', async () => {
    const db = makeDb({
      admissions: ok({
        id: ADMISSION_ID,
        status: 'admitted',
        total_fee: '120000.00',
        amount_paid: '40000.00',
        payment_status: 'partial',
      }),
      fee_installments: ok([
        {
          id: INST_1_ID,
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          installment_number: 1,
          amount: '40000.00',
          due_date: '2026-09-15',
          amount_paid: '0.00',
          status: 'pending',
        },
      ]),
    });

    const plan = await getInstallmentPlan(db, ACCOUNT_ID, ADMISSION_ID);
    expect(plan.unallocated_paid).toBe(40000);
  });

  it('returns empty installments for admission without plan', async () => {
    const db = makeDb({
      admissions: ok({
        id: ADMISSION_ID,
        status: 'admitted',
        total_fee: '120000.00',
        amount_paid: '0.00',
        payment_status: 'pending',
      }),
      fee_installments: ok([]),
    });

    const plan = await getInstallmentPlan(db, ACCOUNT_ID, ADMISSION_ID);
    expect(plan.installments).toHaveLength(0);
    expect(plan.unallocated_paid).toBe(0);
  });
});
describe('createInstallmentPlan', () => {
  it('creates a valid installment plan', async () => {
    const db = makeDb({
      admissions: [
        ok({
          id: ADMISSION_ID,
          status: 'admitted',
          total_fee: '120000.00',
          amount_paid: '0.00',
          payment_status: 'pending',
        }),
        ok({
          id: ADMISSION_ID,
          status: 'admitted',
          total_fee: '120000.00',
          amount_paid: '0.00',
          payment_status: 'pending',
        }),
      ],
      payments: [ok([], 0), ok([], 0)],
      fee_installments: [
        ok([]),
        ok([
          {
            id: INST_1_ID,
            account_id: ACCOUNT_ID,
            admission_id: ADMISSION_ID,
            installment_number: 1,
            amount: '40000.00',
            due_date: '2026-09-15',
            amount_paid: '0.00',
            status: 'pending',
          },
          {
            id: INST_2_ID,
            account_id: ACCOUNT_ID,
            admission_id: ADMISSION_ID,
            installment_number: 2,
            amount: '40000.00',
            due_date: '2026-12-15',
            amount_paid: '0.00',
            status: 'pending',
          },
          {
            id: INST_3_ID,
            account_id: ACCOUNT_ID,
            admission_id: ADMISSION_ID,
            installment_number: 3,
            amount: '40000.00',
            due_date: '2027-03-15',
            amount_paid: '0.00',
            status: 'pending',
          },
        ]),
        ok([
          { id: INST_1_ID, account_id: ACCOUNT_ID, admission_id: ADMISSION_ID, installment_number: 1, amount: '40000.00', due_date: '2026-09-15', amount_paid: '0.00', status: 'pending' },
          { id: INST_2_ID, account_id: ACCOUNT_ID, admission_id: ADMISSION_ID, installment_number: 2, amount: '40000.00', due_date: '2026-12-15', amount_paid: '0.00', status: 'pending' },
          { id: INST_3_ID, account_id: ACCOUNT_ID, admission_id: ADMISSION_ID, installment_number: 3, amount: '40000.00', due_date: '2027-03-15', amount_paid: '0.00', status: 'pending' },
        ]),
      ],
    });

    const plan = await createInstallmentPlan(db, ACCOUNT_ID, ADMISSION_ID, {
      installments: [
        { installment_number: 1, amount: 40000, due_date: '2026-09-15' },
        { installment_number: 2, amount: 40000, due_date: '2026-12-15' },
        { installment_number: 3, amount: 40000, due_date: '2027-03-15' },
      ],
    });

    expect(plan.installments).toHaveLength(3);
    expect(plan.total_fee).toBe(120000);
  });

  it('rejects when plan already exists', async () => {
    const db = makeDb({
      admissions: ok({
        id: ADMISSION_ID,
        status: 'admitted',
        total_fee: '120000.00',
        amount_paid: '0.00',
        payment_status: 'pending',
      }),
      fee_installments: ok([{ id: INST_1_ID }]),
    });

    await expect(
      createInstallmentPlan(db, ACCOUNT_ID, ADMISSION_ID, {
        installments: [
          { installment_number: 1, amount: 120000, due_date: '2026-09-15' },
        ],
      }),
    ).rejects.toThrow(InstallmentsConflictError);
  });

  it('rejects when total does not equal total_fee', async () => {
    const db = makeDb({
      admissions: ok({
        id: ADMISSION_ID,
        status: 'admitted',
        total_fee: '120000.00',
        amount_paid: '0.00',
        payment_status: 'pending',
      }),
      fee_installments: ok([]),
    });

    await expect(
      createInstallmentPlan(db, ACCOUNT_ID, ADMISSION_ID, {
        installments: [
          { installment_number: 1, amount: 50000, due_date: '2026-09-15' },
        ],
      }),
    ).rejects.toThrow(InstallmentsValidationError);
  });
});
describe('suggestInstallmentAllocation', () => {
  it('skips fully paid installments', async () => {
    const db = makeDb({
      admissions: ok({
        id: ADMISSION_ID,
        status: 'admitted',
        total_fee: '120000.00',
        amount_paid: '0.00',
        payment_status: 'pending',
      }),
      fee_installments: ok([
        {
          id: INST_1_ID,
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          installment_number: 1,
          amount: '40000.00',
          due_date: '2026-09-15',
          amount_paid: '40000.00',
          status: 'paid',
        },
        {
          id: INST_2_ID,
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          installment_number: 2,
          amount: '40000.00',
          due_date: '2026-12-15',
          amount_paid: '0.00',
          status: 'pending',
        },
      ]),
    });

    const suggestion = await suggestInstallmentAllocation(
      db,
      ACCOUNT_ID,
      ADMISSION_ID,
      50000,
    );
    expect(suggestion.allocations).toHaveLength(1);
    expect(suggestion.allocations[0].installment_id).toBe(INST_2_ID);
    expect(suggestion.total_allocated).toBe(40000);
  });

  it('allocates across multiple installments', async () => {
    const db = makeDb({
      admissions: ok({
        id: ADMISSION_ID,
        status: 'admitted',
        total_fee: '120000.00',
        amount_paid: '0.00',
        payment_status: 'pending',
      }),
      fee_installments: ok([
        {
          id: INST_1_ID,
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          installment_number: 1,
          amount: '40000.00',
          due_date: '2026-09-15',
          amount_paid: '0.00',
          status: 'pending',
        },
        {
          id: INST_2_ID,
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          installment_number: 2,
          amount: '40000.00',
          due_date: '2026-12-15',
          amount_paid: '0.00',
          status: 'pending',
        },
        {
          id: INST_3_ID,
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          installment_number: 3,
          amount: '40000.00',
          due_date: '2027-03-15',
          amount_paid: '0.00',
          status: 'pending',
        },
      ]),
    });

    const suggestion = await suggestInstallmentAllocation(
      db,
      ACCOUNT_ID,
      ADMISSION_ID,
      50000,
    );
    expect(suggestion.allocations).toHaveLength(2);
    expect(suggestion.allocations[0].suggested_amount).toBe(40000);
    expect(suggestion.allocations[1].suggested_amount).toBe(10000);
    expect(suggestion.total_allocated).toBe(50000);
  });

  it('fills partial installment first', async () => {
    const db = makeDb({
      admissions: ok({
        id: ADMISSION_ID,
        status: 'admitted',
        total_fee: '120000.00',
        amount_paid: '0.00',
        payment_status: 'pending',
      }),
      fee_installments: ok([
        {
          id: INST_1_ID,
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          installment_number: 1,
          amount: '40000.00',
          due_date: '2026-09-15',
          amount_paid: '20000.00',
          status: 'partial',
        },
        {
          id: INST_2_ID,
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          installment_number: 2,
          amount: '40000.00',
          due_date: '2026-12-15',
          amount_paid: '0.00',
          status: 'pending',
        },
      ]),
    });

    const suggestion = await suggestInstallmentAllocation(
      db,
      ACCOUNT_ID,
      ADMISSION_ID,
      50000,
    );
    expect(suggestion.allocations[0].installment_id).toBe(INST_1_ID);
    expect(suggestion.allocations[0].suggested_amount).toBe(20000);
    expect(suggestion.allocations[1].installment_id).toBe(INST_2_ID);
    expect(suggestion.allocations[1].suggested_amount).toBe(30000);
  });

  it('never suggests more than remaining balance', async () => {
    const db = makeDb({
      admissions: ok({
        id: ADMISSION_ID,
        status: 'admitted',
        total_fee: '120000.00',
        amount_paid: '0.00',
        payment_status: 'pending',
      }),
      fee_installments: ok([
        {
          id: INST_1_ID,
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          installment_number: 1,
          amount: '40000.00',
          due_date: '2026-09-15',
          amount_paid: '0.00',
          status: 'pending',
        },
      ]),
    });

    const suggestion = await suggestInstallmentAllocation(
      db,
      ACCOUNT_ID,
      ADMISSION_ID,
      100000,
    );
    expect(suggestion.allocations[0].suggested_amount).toBe(40000);
    expect(suggestion.total_allocated).toBe(40000);
  });
});
describe('recordInstallmentPayment', () => {
  const successRpcResult = {
    payment: {
      id: 'payment-1',
      account_id: ACCOUNT_ID,
      admission_id: ADMISSION_ID,
      amount: '50000.00',
      payment_date: '2026-09-06',
      payment_method: 'cash',
      reference_number: null,
      notes: null,
      created_at: '2026-09-06T09:00:00Z',
    },
    allocations: [
      { id: 'alloc-1', payment_id: 'payment-1', installment_id: INST_2_ID, amount: '40000.00' },
      { id: 'alloc-2', payment_id: 'payment-1', installment_id: INST_3_ID, amount: '10000.00' },
    ],
    installments: [
      { id: INST_2_ID, installment_number: 2, amount: '40000.00', amount_paid: '40000.00', status: 'paid', due_date: '2026-12-15' },
      { id: INST_3_ID, installment_number: 3, amount: '40000.00', amount_paid: '10000.00', status: 'partial', due_date: '2027-03-15' },
    ],
  };

  it('records a payment allocated to multiple installments', async () => {
    const db = makeDb(
      {
        admissions: ok({
          id: ADMISSION_ID,
          status: 'admitted',
          total_fee: '120000.00',
          amount_paid: '90000.00',
          payment_status: 'partial',
        }),
      },
      [ok(successRpcResult)],
    );

    const result = await recordInstallmentPayment(db, ACCOUNT_ID, ADMISSION_ID, {
      amount: 50000,
      payment_method: 'cash',
      payment_date: '2026-09-06',
      allocations: [
        { installment_id: INST_2_ID, amount: 40000 },
        { installment_id: INST_3_ID, amount: 10000 },
      ],
    });

    expect(result.payment.amount).toBe(50000);
    expect(result.allocations).toHaveLength(2);
    expect(result.summary.total_paid).toBe(90000);

    const calls = rpcCallsOf(db);
    expect(calls).toHaveLength(1);
    expect(calls[0].fn).toBe('record_installment_payment');
    expect(calls[0].args.p_amount).toBe(50000);
  });

  it('maps OVERPAYMENT to conflict error', async () => {
    const db = makeDb({}, [err('OVERPAYMENT')]);
    await expect(
      recordInstallmentPayment(db, ACCOUNT_ID, ADMISSION_ID, {
        amount: 999999,
        payment_method: 'cash',
        payment_date: '2026-09-06',
        allocations: [],
      }),
    ).rejects.toThrow(InstallmentsConflictError);
  });

  it('maps ADMISSION_NOT_FOUND to not-found error', async () => {
    const db = makeDb({}, [err('ADMISSION_NOT_FOUND')]);
    await expect(
      recordInstallmentPayment(db, ACCOUNT_ID, ADMISSION_ID, {
        amount: 50000,
        payment_method: 'cash',
        payment_date: '2026-09-06',
        allocations: [],
      }),
    ).rejects.toThrow(InstallmentsNotFoundError);
  });

  it('validates input before calling RPC', async () => {
    const db = makeDb({});
    await expect(
      recordInstallmentPayment(db, ACCOUNT_ID, ADMISSION_ID, {
        amount: 0,
        payment_method: 'cash',
        payment_date: '2026-09-06',
        allocations: [],
      }),
    ).rejects.toThrow(InstallmentsValidationError);
    expect(rpcCallsOf(db)).toHaveLength(0);
  });

  it('maps INSTALLMENT_FOREIGN to conflict error', async () => {
    const db = makeDb({}, [err('INSTALLMENT_FOREIGN')]);
    await expect(
      recordInstallmentPayment(db, ACCOUNT_ID, ADMISSION_ID, {
        amount: 50000,
        payment_method: 'cash',
        payment_date: '2026-09-06',
        allocations: [{ installment_id: INST_1_ID, amount: 50000 }],
      }),
    ).rejects.toThrow(InstallmentsConflictError);
  });
});




