// ============================================================
// Unit tests for src/lib/fees/service.ts.
//
// Uses the same hand-rolled Supabase query-builder mock style as
// src/lib/attendance/service.test.ts: each table maps to a FIFO
// queue consumed by terminal operations. Extended for the fees
// service with:
//   * an rpc() queue + recorded call args (record_student_payment),
//   * `count` on results (the head-only exact-count query in
//     getStudentFeeSummary).
//
// These tests assert meaningful business behaviour — ownership
// enforcement, scoping of the insert, aggregation, outstanding
// balance and conflict mapping — not mock call counts.
// ============================================================

import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  FeesConflictError,
  FeesNotFoundError,
  FeesValidationError,
  getStudentFeeSummary,
  listStudentPayments,
  recordPayment,
} from './service';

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
    update: () => FakeBuilder;
    maybeSingle: () => Promise<QueryResult>;
    single: () => Promise<QueryResult>;
    insert: () => Promise<{ error: null }>;
    upsert: () => Promise<{ error: null }>;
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
      update: () => builder(table),
      maybeSingle: () => Promise.resolve(next(table)),
      single: () => Promise.resolve(next(table)),
      insert: () => Promise.resolve({ error: null }),
      upsert: () => Promise.resolve({ error: null }),
    };
    // Allow `await db.from(...).select().eq()` style list/count queries.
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
      return Promise.resolve(
        rpcQueue.length > 0 ? (rpcQueue.shift() as QueryResult) : ok(null),
      );
    },
  };
  return Object.assign(client as object, { __rpcCalls: rpcCalls }) as unknown as SupabaseClient;
}

const rpcCallsOf = (db: SupabaseClient): RpcCall[] =>
  (db as unknown as { __rpcCalls: RpcCall[] }).__rpcCalls;

const ACCOUNT_ID = 'acc-1';
// admissionId IS validated as a UUID by the fees service.
const ADMISSION_ID = '11111111-1111-4111-8111-111111111111';
const FOREIGN_ID = '22222222-2222-4222-8222-222222222222';

/** Admission row shape returned by the summary SELECT embed. */
function admissionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ADMISSION_ID,
    status: 'admitted',
    total_fee: '10000.00',
    amount_paid: '2500.00',
    payment_status: 'partial',
    contact: { name: 'Amit Kumar' },
    course: { name: 'NEET Foundation' },
    batch: { name: 'Morning Batch' },
    ...overrides,
  };
}

describe('getStudentFeeSummary', () => {
  it('returns authoritative totals from the admission row plus ledger count', async () => {
    const db = makeDb({
      admissions: ok(admissionRow()),
      payments: ok(null, 3),
    });

    const summary = await getStudentFeeSummary(db, ACCOUNT_ID, ADMISSION_ID);

    expect(summary).toEqual({
      admission_id: ADMISSION_ID,
      student_name: 'Amit Kumar',
      course_name: 'NEET Foundation',
      batch_name: 'Morning Batch',
      total_fee: 10000,
      total_paid: 2500,
      outstanding: 7500,
      payment_count: 3,
      payment_status: 'partial',
      admission_status: 'admitted',
    });
  });

  it('clamps the outstanding balance at zero instead of going negative', async () => {
    const db = makeDb({
      admissions: ok(admissionRow({ amount_paid: '10000.00', payment_status: 'paid' })),
      payments: ok(null, 4),
    });

    const summary = await getStudentFeeSummary(db, ACCOUNT_ID, ADMISSION_ID);

    expect(summary.outstanding).toBe(0);
    expect(summary.total_paid).toBe(10000);
  });

  it('throws FeesNotFoundError for an unknown or foreign admission', async () => {
    const db = makeDb({ admissions: ok(null) });

    await expect(
      getStudentFeeSummary(db, ACCOUNT_ID, FOREIGN_ID),
    ).rejects.toThrow(FeesNotFoundError);
  });

  it('rejects a malformed admission id before touching the database', async () => {
    const db = makeDb({});

    await expect(
      getStudentFeeSummary(db, ACCOUNT_ID, 'not-a-uuid'),
    ).rejects.toThrow(FeesValidationError);
  });
});

describe('listStudentPayments', () => {
  it('returns the account-scoped newest-first rows with numeric amounts', async () => {
    const db = makeDb({
      admissions: ok(admissionRow()),
      payments: ok([
        {
          id: 'p-2',
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          amount: '2500.00',
          payment_date: '2026-08-20',
          payment_method: 'upi',
          reference_number: 'UPI/9931',
          notes: null,
          created_at: '2026-08-20T10:00:00Z',
        },
        {
          id: 'p-1',
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          amount: '1000.50',
          payment_date: '2026-08-01',
          payment_method: 'cash',
          reference_number: null,
          notes: 'First installment',
          created_at: '2026-08-01T09:00:00Z',
        },
      ]),
    });

    const payments = await listStudentPayments(db, ACCOUNT_ID, ADMISSION_ID);

    // The DB orders; the service must preserve that order and
    // normalise NUMERIC strings into numbers.
    expect(payments.map((p) => p.id)).toEqual(['p-2', 'p-1']);
    expect(payments[0].amount).toBe(2500);
    expect(payments[1].amount).toBe(1000.5);
    expect(payments[1].reference_number).toBeNull();
    expect(payments[1].notes).toBe('First installment');
    // Double scoping survives the mapping.
    for (const p of payments) {
      expect(p.account_id).toBe(ACCOUNT_ID);
      expect(p.admission_id).toBe(ADMISSION_ID);
    }
  });

  it('throws FeesNotFoundError when the admission is not in this account', async () => {
    const db = makeDb({ admissions: ok(null) });

    await expect(
      listStudentPayments(db, ACCOUNT_ID, FOREIGN_ID),
    ).rejects.toThrow(FeesNotFoundError);
  });
});

describe('recordPayment', () => {
  const input = {
    amount: '2500',
    payment_date: '2026-08-24',
    payment_method: 'upi' as const,
    reference_number: ' UPI/4422 ',
  };

  it('delegates an account-scoped insert to the RPC and returns receipt + fresh summary', async () => {
    const rpcResult = ok({
      id: 'p-new',
      account_id: ACCOUNT_ID,
      admission_id: ADMISSION_ID,
      amount: '2500.00',
      payment_date: '2026-08-24',
      payment_method: 'upi',
      reference_number: 'UPI/4422',
      notes: null,
      created_at: '2026-08-24T12:00:00Z',
    });
    // After the write, the summary re-read sees the updated aggregate.
    const db = makeDb(
      {
        admissions: [
          ok(admissionRow({ amount_paid: '5000.00', payment_status: 'partial' })),
        ],
        payments: [ok(null, 2)],
      },
      [rpcResult],
    );

    const result = await recordPayment(db, ACCOUNT_ID, ADMISSION_ID, input);

    const calls = rpcCallsOf(db);
    expect(calls).toHaveLength(1);
    expect(calls[0].fn).toBe('record_student_payment');
    // The insert is scoped to the authenticated account — never a
    // client-supplied org id.
    expect(calls[0].args['p_account_id']).toBe(ACCOUNT_ID);
    expect(calls[0].args['p_admission_id']).toBe(ADMISSION_ID);
    expect(calls[0].args['p_amount']).toBe(2500);
    expect(calls[0].args['p_payment_method']).toBe('upi');
    expect(calls[0].args['p_payment_date']).toBe('2026-08-24');
    // Optional text is trimmed before it reaches the database.
    expect(calls[0].args['p_reference_number']).toBe('UPI/4422');

    expect(result.payment.id).toBe('p-new');
    expect(result.payment.amount).toBe(2500);
    // Summary comes from the post-write re-read, not client math.
    expect(result.summary.total_paid).toBe(5000);
    expect(result.summary.outstanding).toBe(5000);
    expect(result.summary.payment_count).toBe(2);
  });

  it('aggregates multiple partial payments through successive writes', async () => {
    // First write: paid goes 0 -> 4000 on a 12000 fee.
    const first = makeDb(
      {
        admissions: [
          ok(
            admissionRow({
              total_fee: '12000.00',
              amount_paid: '4000.00',
              payment_status: 'partial',
            }),
          ),
        ],
        payments: [ok(null, 1)],
      },
      [
        ok({
          id: 'p-1',
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          amount: '4000.00',
          payment_date: '2026-08-10',
          payment_method: 'cash',
          reference_number: null,
          notes: null,
          created_at: '2026-08-10T09:00:00Z',
        }),
      ],
    );
    await recordPayment(first, ACCOUNT_ID, ADMISSION_ID, {
      amount: '4000',
      payment_date: '2026-08-10',
      payment_method: 'cash',
    });

    // Second write: paid goes 4000 -> 9000.
    const second = makeDb(
      {
        admissions: [
          ok(
            admissionRow({
              total_fee: '12000.00',
              amount_paid: '9000.00',
              payment_status: 'partial',
            }),
          ),
        ],
        payments: [ok(null, 2)],
      },
      [
        ok({
          id: 'p-2',
          account_id: ACCOUNT_ID,
          admission_id: ADMISSION_ID,
          amount: '5000.00',
          payment_date: '2026-08-24',
          payment_method: 'card',
          reference_number: null,
          notes: null,
          created_at: '2026-08-24T09:00:00Z',
        }),
      ],
    );
    const result = await recordPayment(second, ACCOUNT_ID, ADMISSION_ID, {
      amount: '5000',
      payment_date: '2026-08-24',
      payment_method: 'card',
    });

    expect(result.summary.total_fee).toBe(12000);
    expect(result.summary.total_paid).toBe(9000); // 4000 + 5000
    expect(result.summary.outstanding).toBe(3000);
    expect(result.summary.payment_count).toBe(2);
    expect(result.summary.payment_status).toBe('partial');
  });

  it('rejects overpayment as a conflict (409), not a validation error', async () => {
    const db = makeDb({}, [err('OVERPAYMENT')]);

    await expect(
      recordPayment(db, ACCOUNT_ID, ADMISSION_ID, {
        ...input,
        amount: '999999',
      }),
    ).rejects.toThrow(FeesConflictError);
  });

  it('maps a cancelled admission from the RPC to a conflict error', async () => {
    const db = makeDb({}, [err('ADMISSION_CANCELLED')]);

    await expect(
      recordPayment(db, ACCOUNT_ID, ADMISSION_ID, input),
    ).rejects.toThrow(FeesConflictError);
  });

  it('maps an unknown/foreign admission surfaced by the RPC to 404', async () => {
    const db = makeDb({}, [err('ADMISSION_NOT_FOUND')]);

    await expect(
      recordPayment(db, ACCOUNT_ID, FOREIGN_ID, input),
    ).rejects.toThrow(FeesNotFoundError);
  });

  it('validates the payload before writing anything', async () => {
    const db = makeDb({});

    await expect(
      recordPayment(db, ACCOUNT_ID, ADMISSION_ID, { ...input, amount: 0 }),
    ).rejects.toThrow(FeesValidationError);
    await expect(
      recordPayment(db, ACCOUNT_ID, ADMISSION_ID, { ...input, amount: -10 }),
    ).rejects.toThrow(FeesValidationError);
    await expect(
      recordPayment(db, ACCOUNT_ID, ADMISSION_ID, {
        ...input,
        payment_date: '2026-02-30',
      }),
    ).rejects.toThrow(FeesValidationError);

    // No RPC call may have been attempted for invalid payloads.
    expect(rpcCallsOf(db)).toHaveLength(0);
  });

  it('rejects a malformed admission id without touching the database', async () => {
    const db = makeDb({});

    await expect(
      recordPayment(db, ACCOUNT_ID, 'nope', input),
    ).rejects.toThrow(FeesValidationError);
    expect(rpcCallsOf(db)).toHaveLength(0);
  });
});