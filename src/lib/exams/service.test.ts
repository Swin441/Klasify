// ============================================================
// Unit tests for src/lib/exams/service.ts.
//
// Same hand-rolled Supabase FIFO-mock style as attendance/fees, with
// two additions the exams service needs:
//   * in() filters and delete()/update() chains (marks cleanup),
//   * a call recorder (__calls) so multi-tenant SCOPING arguments -
//     eq('account_id', ...) / in('result_id', ...) / upsert
//     onConflict keys - can be asserted as real business behaviour.
// ============================================================

import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ExamsConflictError,
  ExamsNotFoundError,
  ExamsValidationError,
  createExam,
  getExamDetail,
  getExamRoster,
  getStudentExamHistory,
  listExams,
  saveExamResults,
} from './service';

type QueryResult = { data: unknown; error: Record<string, unknown> | null };

const ok = (data: unknown): QueryResult => ({ data, error: null });
const fail = (error: Record<string, unknown>): QueryResult => ({
  data: null,
  error,
});

interface RecordedCall {
  table: string;
  method: string;
  args?: unknown[];
}

function makeDb(
  tables: Record<string, QueryResult | QueryResult[]>,
): SupabaseClient {
  const queues = new Map<string, QueryResult[]>();
  for (const [table, cfg] of Object.entries(tables)) {
    queues.set(table, Array.isArray(cfg) ? [...cfg] : [cfg]);
  }
  const calls: RecordedCall[] = [];

  const next = (table: string): QueryResult => {
    const queue = queues.get(table) ?? [];
    return queue.length > 0 ? (queue.shift() as QueryResult) : ok(null);
  };

  interface FakeBuilder {
    from: (t: string) => FakeBuilder;
    select: () => FakeBuilder;
    eq: (col: string, value: unknown) => FakeBuilder;
    in: (col: string, values: unknown[]) => FakeBuilder;
    order: () => FakeBuilder;
    update: () => FakeBuilder;
    delete: () => FakeBuilder;
    insert: (payload: unknown) => FakeBuilder;
    upsert: (
      payload: unknown,
      opts?: Record<string, unknown>,
    ) => Promise<QueryResult>;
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
      select: () => {
        calls.push({ table, method: 'select' });
        return builder(table);
      },
      eq: (col: string, value: unknown) => {
        calls.push({ table, method: 'eq', args: [col, value] });
        return builder(table);
      },
      in: (col: string, values: unknown[]) => {
        calls.push({ table, method: 'in', args: [col, values] });
        return builder(table);
      },
      order: () => builder(table),
      update: () => {
        calls.push({ table, method: 'update' });
        return builder(table);
      },
      delete: () => {
        calls.push({ table, method: 'delete' });
        return builder(table);
      },
      insert: (payload: unknown) => {
        calls.push({ table, method: 'insert', args: [payload] });
        return builder(table);
      },
      upsert: (payload: unknown, opts?: Record<string, unknown>) => {
        calls.push({
          table,
          method: 'upsert',
          args: [payload, opts ?? null],
        });
        return Promise.resolve(next(table));
      },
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
  };
  return Object.assign(client as object, {
    __calls: calls,
  }) as unknown as SupabaseClient;
}

const callsOf = (db: SupabaseClient): RecordedCall[] =>
  (db as unknown as { __calls: RecordedCall[] }).__calls;

// ------------------------------------------------------------
// Fixtures - IDs must be UUIDs wherever the service validates them
// ------------------------------------------------------------

const ACCOUNT_ID = 'acc-1';
const USER_ID = 'user-1';
const BATCH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const EXAM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01';
const SUBJECT_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccc01';
const SUBJECT_B = 'cccccccc-cccc-4ccc-8ccc-cccccccccc02';
const ADM_A = 'dddddddd-dddd-4ddd-8ddd-dddddddddd01';
const ADM_B = 'dddddddd-dddd-4ddd-8ddd-dddddddddd02';

function examRow(overrides: Record<string, unknown> = {}) {
  return {
    id: EXAM_ID,
    account_id: ACCOUNT_ID,
    batch_id: BATCH_ID,
    // What Postgres would hand back after the service trims on insert.
    name: 'Weekly Test 1',
    exam_date: '2026-09-01',
    status: 'scheduled',
    created_at: '2026-08-30T10:00:00Z',
    batch: { id: BATCH_ID, name: 'Morning Batch' },
    ...overrides,
  };
}

const subjectRows = [
  {
    id: SUBJECT_A,
    exam_id: EXAM_ID,
    name: 'English',
    maximum_marks: '100',
  },
  {
    id: SUBJECT_B,
    exam_id: EXAM_ID,
    name: 'Maths',
    maximum_marks: '150',
  },
];

const createInput = {
  batch_id: BATCH_ID,
  name: '  Weekly Test 1  ',
  exam_date: '2026-09-01',
  subjects: [
    { name: 'English', maximum_marks: 100 },
    { name: 'Maths', maximum_marks: 150 },
  ],
};

/** Queue layout for one successful saveExamResults round trip. */
function saveQueues(savedRows: Array<Record<string, unknown>>) {
  return {
    exam_events: ok(examRow({ name: 'Weekly Test 1' })),
    exam_event_subjects: ok(subjectRows),
    admissions: ok([{ id: ADM_A }, { id: ADM_B }]),
    exam_event_results: [
      ok(null), // upsert terminal
      ok(savedRows), // post-save refetch
    ],
    exam_event_marks: [ok(null), ok(null)], // upsert terminal, delete terminal
  };
}

describe('createExam', () => {
  it('creates the exam and subjects, returning typed detail', async () => {
    const db = makeDb({
      batches: ok({ id: BATCH_ID }),
      exam_events: [ok(examRow())],
      exam_event_subjects: [ok(subjectRows)],
    });

    const created = await createExam(db, ACCOUNT_ID, USER_ID, createInput);

    expect(created.name).toBe('Weekly Test 1'); // trimmed
    expect(created.batch?.name).toBe('Morning Batch');
    expect(created.subjects.map((s) => s.maximum_marks)).toEqual([100, 150]);
    // The exam insert carries the authenticated user + account.
    const insert = callsOf(db).find(
      (c) => c.table === 'exam_events' && c.method === 'insert',
    );
    const payload = (insert?.args?.[0] ?? {}) as Record<string, unknown>;
    expect(payload['account_id']).toBe(ACCOUNT_ID);
    expect(payload['batch_id']).toBe(BATCH_ID);
    expect(payload['created_by']).toBe(USER_ID);
    expect(payload['name']).toBe('Weekly Test 1'); // trimmed on insert
  });

  it('rejects a foreign or unknown batch with 404', async () => {
    const db = makeDb({ batches: ok(null) });

    await expect(
      createExam(db, ACCOUNT_ID, USER_ID, createInput),
    ).rejects.toThrow(ExamsNotFoundError);
  });

  it('maps a duplicate batch/date/name to a conflict error', async () => {
    const db = makeDb({
      batches: ok({ id: BATCH_ID }),
      exam_events: [
        fail({
          code: '23505',
          message: 'duplicate key value violates unique constraint',
        }),
      ],
    });

    await expect(
      createExam(db, ACCOUNT_ID, USER_ID, createInput),
    ).rejects.toThrow(ExamsConflictError);
  });

  it('validates the payload before touching the database', async () => {
    const db = makeDb({});
    const bad = { ...createInput, subjects: [] };

    await expect(
      createExam(db, ACCOUNT_ID, USER_ID, bad as typeof createInput),
    ).rejects.toThrow(ExamsValidationError);
    expect(callsOf(db)).toHaveLength(0);
  });

  it('rolls the exam back when the subject insert fails', async () => {
    const db = makeDb({
      batches: ok({ id: BATCH_ID }),
      exam_events: [
        ok(examRow()),
        ok(null), // consumed by the compensating delete chain
      ],
      exam_event_subjects: [fail({ message: 'subject insert exploded' })],
    });

    await expect(
      createExam(db, ACCOUNT_ID, USER_ID, createInput),
    ).rejects.toThrow(/Failed to create the exam subjects/);

    // The compensating delete is scoped to this account's exam row.
    const del = callsOf(db).find(
      (c) => c.table === 'exam_events' && c.method === 'delete',
    );
    expect(del).toBeDefined();
    expect(
      callsOf(db).some(
        (c) =>
          c.method === 'eq' &&
          c.args?.[0] === 'account_id' &&
          c.args?.[1] === ACCOUNT_ID,
      ),
    ).toBe(true);
  });
});

describe('listExams', () => {
  it('returns exams newest-date-first with batch context, account scoped', async () => {
    const olderExam = examRow({ name: 'Unit Test', exam_date: '2026-08-01' });
    const newerExam = examRow({
      name: 'Monthly Test',
      exam_date: '2026-09-20',
    });
    const db = makeDb({ exam_events: [ok([newerExam, olderExam])] });

    const exams = await listExams(db, ACCOUNT_ID);

    expect(exams.map((e) => e.name)).toEqual(['Monthly Test', 'Unit Test']);
    expect(exams[0].batch?.name).toBe('Morning Batch');
    // Every read is pinned to the caller's account.
    expect(callsOf(db)).toContainEqual({
      table: 'exam_events',
      method: 'eq',
      args: ['account_id', ACCOUNT_ID],
    });
  });

  it('applies an optional batch filter', async () => {
    const db = makeDb({ exam_events: [ok([])] });

    await listExams(db, ACCOUNT_ID, { batchId: BATCH_ID });

    expect(callsOf(db)).toContainEqual({
      table: 'exam_events',
      method: 'eq',
      args: ['batch_id', BATCH_ID],
    });
  });
});

describe('getExamDetail / getExamRoster', () => {
  it('returns detail with numeric subject maximums', async () => {
    const db = makeDb({
      exam_events: [ok(examRow())],
      exam_event_subjects: [ok(subjectRows)],
    });

    const detail = await getExamDetail(db, ACCOUNT_ID, EXAM_ID);
    expect(detail.subjects).toHaveLength(2);
    expect(detail.subjects[0].maximum_marks).toBe(100);
  });

  it('merges admissions with saved results and marks for reopening', async () => {
    const db = makeDb({
      exam_events: [ok(examRow())],
      exam_event_subjects: [ok(subjectRows)],
      admissions: ok([
        {
          id: ADM_A,
          status: 'admitted',
          contact: { name: 'Rahul Das', phone: '98' },
        },
        { id: ADM_B, status: 'admitted', contact: { name: 'Priya Sharma' } },
      ]),
      exam_event_results: [
        ok([
          {
            id: 'res-a',
            admission_id: ADM_A,
            absent: false,
            total_obtained: '160',
            total_maximum: '250',
          },
          {
            id: 'res-b',
            admission_id: ADM_B,
            absent: true,
            total_obtained: null,
            total_maximum: '250',
          },
        ]),
      ],
      exam_event_marks: [
        ok([
          {
            result_id: 'res-a',
            exam_subject_id: SUBJECT_A,
            marks_obtained: '78',
          },
          {
            result_id: 'res-a',
            exam_subject_id: SUBJECT_B,
            marks_obtained: '82',
          },
        ]),
      ],
    });

    const roster = await getExamRoster(db, ACCOUNT_ID, EXAM_ID);

    expect(roster.roster).toHaveLength(2);
    const rahul = roster.roster.find((r) => r.admission_id === ADM_A)!;
    expect(rahul.student_name).toBe('Rahul Das');
    expect(rahul.has_result).toBe(true);
    expect(rahul.absent).toBe(false);
    expect(rahul.marks).toEqual({ [SUBJECT_A]: 78, [SUBJECT_B]: 82 });
    const priya = roster.roster.find((r) => r.admission_id === ADM_B)!;
    expect(priya.absent).toBe(true);
    expect(priya.marks).toEqual({});
  });

  it('throws 404 for a foreign or unknown exam', async () => {
    const db = makeDb({ exam_events: [ok(null)] });

    await expect(getExamRoster(db, ACCOUNT_ID, EXAM_ID)).rejects.toThrow(
      ExamsNotFoundError,
    );
  });
});

describe('saveExamResults', () => {
  const savedRows = [
    {
      id: 'res-a',
      admission_id: ADM_A,
      absent: false,
      total_obtained: '160',
      total_maximum: '250',
    },
    {
      id: 'res-b',
      admission_id: ADM_B,
      absent: true,
      total_obtained: null,
      total_maximum: '250',
    },
  ];
  const payload = {
    results: [
      {
        admission_id: ADM_A,
        absent: false,
        marks: { [SUBJECT_A]: 78, [SUBJECT_B]: 82 },
      },
      { admission_id: ADM_B, absent: true },
    ],
  };

  it('upserts results with authoritative totals and per-subject marks', async () => {
    const db = makeDb(saveQueues(savedRows));

    const result = await saveExamResults(
      db,
      ACCOUNT_ID,
      USER_ID,
      EXAM_ID,
      payload,
    );

    expect(result.saved_count).toBe(2);
    expect(result.results[0].total_obtained).toBe(160);
    expect(result.results[0].total_maximum).toBe(250);

    // Result upsert is keyed on the business UNIQUE constraint and
    // carries computed totals + the entering user.
    const upsert = callsOf(db).find(
      (c) => c.table === 'exam_event_results' && c.method === 'upsert',
    );
    expect(upsert?.args?.[1]).toEqual({
      onConflict: 'account_id,exam_id,admission_id',
    });
    const rows = upsert?.args?.[0] as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    const rahulRow = rows.find((r) => r['admission_id'] === ADM_A)!;
    expect(rahulRow['total_obtained']).toBe(160);
    expect(rahulRow['total_maximum']).toBe(250);
    expect(rahulRow['entered_by']).toBe(USER_ID);
    expect(rows.find((r) => r['admission_id'] === ADM_B)?.['absent']).toBe(true);

    // Marks reference the RE-FETCHED result ids (not fabricated ones).
    const marksUpsert = callsOf(db).find(
      (c) => c.table === 'exam_event_marks' && c.method === 'upsert',
    );
    const markRows = marksUpsert?.args?.[0] as Array<Record<string, unknown>>;
    expect(markRows.map((m) => m['result_id'])).toEqual(['res-a', 'res-a']);
    expect(markRows.map((m) => m['marks_obtained'])).toEqual([78, 82]);

    // No delete-all: the only delete targets absent students' marks.
    const deletes = callsOf(db).filter(
      (c) => c.table === 'exam_event_marks' && c.method === 'delete',
    );
    expect(deletes).toHaveLength(1);
    expect(callsOf(db)).toContainEqual({
      table: 'exam_event_marks',
      method: 'in',
      args: ['result_id', ['res-b']],
    });
  });

  it('rejects students outside the exam batch', async () => {
    const outsiderId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01';
    const db = makeDb({
      exam_events: [ok(examRow())],
      exam_event_subjects: [ok(subjectRows)],
      admissions: ok([{ id: ADM_A }]), // outsider not in the batch
    });

    await expect(
      saveExamResults(db, ACCOUNT_ID, USER_ID, EXAM_ID, {
        results: [
          {
            admission_id: outsiderId,
            absent: true,
          },
        ],
      }),
    ).rejects.toThrow(/do not belong to the exam batch/);
  });

  it('rejects marks above the subject maximum', async () => {
    const db = makeDb({
      exam_events: [ok(examRow())],
      exam_event_subjects: [ok(subjectRows)],
      admissions: ok([{ id: ADM_A }]),
    });

    await expect(
      saveExamResults(db, ACCOUNT_ID, USER_ID, EXAM_ID, {
        results: [
          {
            admission_id: ADM_A,
            absent: false,
            marks: { [SUBJECT_A]: 101, [SUBJECT_B]: 50 },
          },
        ],
      }),
    ).rejects.toThrow(/exceed a subject's maximum/);
  });

  it('rejects subject ids that belong to another exam', async () => {
    // The exam + its subjects exist; the foreign subject id is simply
    // not among them, so the structural check rejects before any write.
    const db = makeDb({
      exam_events: [ok(examRow())],
      exam_event_subjects: [ok(subjectRows)],
    });

    await expect(
      saveExamResults(db, ACCOUNT_ID, USER_ID, EXAM_ID, {
        results: [
          {
            admission_id: ADM_A,
            absent: false,
            marks: {
              [SUBJECT_A]: 10,
              [SUBJECT_B]: 20,
              'ffffffff-ffff-4fff-8fff-ffffffffffff': 30,
            },
          },
        ],
      }),
    ).rejects.toThrow(/unknown subject/);
    // No writes of any kind may occur.
    expect(
      callsOf(db).filter((c) => c.method === 'upsert' || c.method === 'insert'),
    ).toHaveLength(0);
  });

  it('re-saving an existing result updates rows instead of duplicating', async () => {
    const updatedSaved = [
      {
        id: 'res-a',
        admission_id: ADM_A,
        absent: false,
        total_obtained: '180',
        total_maximum: '250',
      },
    ];
    const db = makeDb(saveQueues(updatedSaved));

    const result = await saveExamResults(
      db,
      ACCOUNT_ID,
      USER_ID,
      EXAM_ID,
      payload,
    );

    // Same UNIQUE key -> same row id comes back with new totals.
    expect(result.results[0].id).toBe('res-a');
    expect(result.results[0].total_obtained).toBe(180);
    expect(callsOf(db)).toContainEqual(
      expect.objectContaining({
        table: 'exam_event_results',
        method: 'upsert',
      }),
    );
  });
});

describe('getStudentExamHistory', () => {
  const NEWER_EXAM = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02';

  it('returns newest-first history with safe percentages and absent rows', async () => {
    const db = makeDb({
      admissions: [ok({ id: ADM_A })],
      exam_event_results: [
        ok([
          {
            exam_id: EXAM_ID,
            absent: false,
            total_obtained: '160',
            total_maximum: '250',
          },
          {
            exam_id: NEWER_EXAM,
            absent: true,
            total_obtained: null,
            total_maximum: '200',
          },
        ]),
      ],
      exam_events: [
        ok([
          {
            id: EXAM_ID,
            name: 'Weekly Test 1',
            exam_date: '2026-09-01',
            batch_id: BATCH_ID,
          },
          {
            id: NEWER_EXAM,
            name: 'Monthly Test',
            exam_date: '2026-09-20',
            batch_id: BATCH_ID,
          },
        ]),
      ],
      batches: [ok([{ id: BATCH_ID, name: 'Morning Batch' }])],
    });

    const history = await getStudentExamHistory(db, ACCOUNT_ID, ADM_A);

    expect(history.map((h) => h.exam_name)).toEqual([
      'Monthly Test', // newest date first
      'Weekly Test 1',
    ]);
    expect(history[0]).toMatchObject({
      absent: true,
      percentage: null,
      batch_name: 'Morning Batch',
      total_obtained: null,
    });
    expect(history[1].percentage).toBe(64); // 160/250
  });

  it('never divides by zero when an exam has zero maximum marks', async () => {
    const db = makeDb({
      admissions: [ok({ id: ADM_A })],
      exam_event_results: [
        ok([
          {
            exam_id: EXAM_ID,
            absent: false,
            total_obtained: '0',
            total_maximum: '0',
          },
        ]),
      ],
      exam_events: [
        ok([
          {
            id: EXAM_ID,
            name: 'Oral Quiz',
            exam_date: '2026-09-01',
            batch_id: BATCH_ID,
          },
        ]),
      ],
      batches: [ok([])],
    });

    const history = await getStudentExamHistory(db, ACCOUNT_ID, ADM_A);
    expect(history[0].total_maximum).toBe(0);
    expect(history[0].percentage).toBeNull();
  });

  it('throws 404 for foreign admissions and 400 for malformed ids', async () => {
    const foreignDb = makeDb({ admissions: [ok(null)] });
    await expect(
      getStudentExamHistory(foreignDb, ACCOUNT_ID, ADM_A),
    ).rejects.toThrow(ExamsNotFoundError);

    const badDb = makeDb({});
    await expect(
      getStudentExamHistory(badDb, ACCOUNT_ID, 'not-a-uuid'),
    ).rejects.toThrow(ExamsValidationError);
  });

  it('scopes every read to the authenticated account', async () => {
    const db = makeDb({
      admissions: [ok(null)],
    });
    await getStudentExamHistory(db, ACCOUNT_ID, ADM_A).catch(() => null);

    expect(callsOf(db)).toContainEqual({
      table: 'admissions',
      method: 'eq',
      args: ['account_id', ACCOUNT_ID],
    });
  });
});