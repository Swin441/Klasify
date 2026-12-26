// ============================================================
// Unit tests for src/lib/coaching/service.ts — course CRUD with
// an OPTIONAL exam_id.
//
// These test the service layer's contract that institutions which
// don't run competitive exams can still build a coaching catalog
// (and deals referencing courses/batches) without an exam. The
// service never requires exam_id; the UI affects the same contract.
//
// Same hand-rolled Supabase FIFO-mock style as src/lib/exams/
// service.test.ts, plus a call recorder (__calls) so we can assert
// that no stale exam lookup / exam filter is issued when exam_id is
// absent. The opt-in DB-only RLS integration tests live in
// rls.integration.test.ts and remain unchanged.
// ============================================================

import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CoachingValidationError,
  createCourse,
  getCourse,
  listCourses,
  updateCourse,
  type CourseInput,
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
    order: () => FakeBuilder;
    update: () => FakeBuilder;
    delete: () => FakeBuilder;
    insert: (payload: unknown) => FakeBuilder;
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

const callsOn = (db: SupabaseClient, table: string) =>
  callsOf(db).filter((c) => c.table === table);

const insertPayload = (db: SupabaseClient, table: string) => {
  const call = callsOf(db).find(
    (c) => c.table === table && c.method === 'insert',
  );
  return (call?.args?.[0] ?? {}) as Record<string, unknown>;
};

// ------------------------------------------------------------
// Fixtures
// ------------------------------------------------------------

const ACCOUNT_ID = 'acc-1';
const EXAM_A = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01';
const EXAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02';
const COURSE_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccc01';

function courseRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: COURSE_A,
    account_id: ACCOUNT_ID,
    exam_id: null,
    name: 'APSC Foundation',
    description: null,
    duration_weeks: 24,
    fee: 15000,
    mode: 'offline',
    status: 'active',
    created_at: '2026-01-01T00:00:00Z',
    exam: null, // from the `*, exam:exams(*)` join
    ...overrides,
  };
}

function validCourseInput(overrides: Partial<CourseInput> = {}): CourseInput {
  return {
    name: '  APSC Foundation  ',
    description: 'Complete preparation',
    duration_weeks: 24,
    fee: 15000,
    mode: 'offline',
    status: 'active',
    ...overrides,
  };
}
// ------------------------------------------------------------
// createCourse
// ------------------------------------------------------------

describe('createCourse (exam_id optional)', () => {
  it('creates a course without an exam', async () => {
    const saved = courseRow();
    const db = makeDb({ courses: [ok(saved)] });

    const result = await createCourse(db, ACCOUNT_ID, validCourseInput());

    expect(result).toEqual(saved);
    // exam_id is persisted as null...
    expect(insertPayload(db, 'courses').exam_id).toBeNull();
    // ...and no exam lookup is issued at all.
    expect(callsOn(db, 'exams')).toHaveLength(0);
  });

  it('creates a course with an exam and validates it belongs to the account', async () => {
    const saved = courseRow({ exam_id: EXAM_A, exam: { id: EXAM_A } });
    const db = makeDb({
      exams: [ok({ id: EXAM_A, account_id: ACCOUNT_ID })],
      courses: [ok(saved)],
    });

    const result = await createCourse(
      db,
      ACCOUNT_ID,
      validCourseInput({ exam_id: EXAM_A }),
    );

    expect(result).toEqual(saved);
    expect(insertPayload(db, 'courses').exam_id).toBe(EXAM_A);
    // The exam must be looked up (ownership check) before the insert.
    expect(callsOn(db, 'exams').length).toBeGreaterThan(0);
  });

  it('rejects an exam that does not belong to the account', async () => {
    const db = makeDb({ exams: [ok(null)], courses: [ok(courseRow())] });

    await expect(
      createCourse(db, ACCOUNT_ID, validCourseInput({ exam_id: EXAM_B })),
    ).rejects.toBeInstanceOf(CoachingValidationError);

    // No insert should be attempted once the exam validation failed.
    expect(insertPayload(db, 'courses')).toEqual({});
  });
});

// ------------------------------------------------------------
// listCourses
// ------------------------------------------------------------

describe('listCourses (exam_id optional)', () => {
  it('lists all account courses without an exam filter', async () => {
    const rows = [
      courseRow(),
      courseRow({ id: 'c2', exam_id: null, exam: null }),
    ];
    const db = makeDb({ courses: [ok(rows)] });

    const result = await listCourses(db, ACCOUNT_ID);

    expect(result).toEqual(rows);
    // Only the account scoping filter is applied — no exam_id restriction.
    const examFilters = callsOn(db, 'courses').filter(
      (c) => c.method === 'eq' && c.args?.[0] === 'exam_id',
    );
    expect(examFilters).toHaveLength(0);
  });

  it('filters by exam_id only when one is requested', async () => {
    const row = courseRow({ exam_id: EXAM_A, exam: { id: EXAM_A } });
    const db = makeDb({ courses: [ok([row])] });

    const result = await listCourses(db, ACCOUNT_ID, { exam_id: EXAM_A });

    expect(result).toEqual([row]);
    const examFilters = callsOn(db, 'courses').filter(
      (c) => c.method === 'eq' && c.args?.[0] === 'exam_id',
    );
    expect(examFilters[0]?.args?.[1]).toBe(EXAM_A);
  });
});

// ------------------------------------------------------------
// getCourse
// ------------------------------------------------------------

describe('getCourse (exam_id optional)', () => {
  it('loads a course whose exam is null', async () => {
    const row = courseRow(); // exam_id null, exam null
    const db = makeDb({ courses: [ok(row)] });

    const result = (await getCourse(db, ACCOUNT_ID, COURSE_A)) as {
      exam_id: unknown;
      exam: unknown;
    };

    expect(result).toEqual(row);
    expect(result.exam_id).toBeNull();
    expect(result.exam).toBeNull();
  });
});

// ------------------------------------------------------------
// updateCourse
// ------------------------------------------------------------

describe('updateCourse (exam_id optional)', () => {
  it('clears an existing exam by updating exam_id to null', async () => {
    const current = courseRow({ exam_id: EXAM_A, exam: { id: EXAM_A } });
    const updated = courseRow({ exam_id: null, exam: null, name: 'Renamed' });
    const db = makeDb({ courses: [ok(current), ok(updated)] });

    const result = await updateCourse(db, ACCOUNT_ID, COURSE_A, {
      name: 'Renamed',
      exam_id: null,
    });

    expect(result).toEqual(updated);
    // Clearing the exam must NOT trigger an exam ownership lookup.
    expect(callsOn(db, 'exams')).toHaveLength(0);
  });

  it('assigns an exam on update only after validating it in the account', async () => {
    const current = courseRow();
    const updated = courseRow({ exam_id: EXAM_A, exam: { id: EXAM_A } });
    const db = makeDb({
      exams: [ok({ id: EXAM_A, account_id: ACCOUNT_ID })],
      courses: [ok(current), ok(updated)],
    });

    const result = await updateCourse(db, ACCOUNT_ID, COURSE_A, {
      exam_id: EXAM_A,
    });

    expect(result).toEqual(updated);
    expect(callsOn(db, 'exams').length).toBeGreaterThan(0);
  });
});