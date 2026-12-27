import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AttendanceNotFoundError,
  AttendanceValidationError,
  findSession,
  getRosterWithAttendance,
  getStudentHistory,
  saveAttendance,
} from './service';

/**
 * Minimal Supabase query-builder mock that mimics the chainable client
 * methods used by the attendance service.
 *
 * Each table maps to a FIFO queue of results: every terminal operation
 * (`maybeSingle`, `single` or awaiting the builder after list filters)
 * consumes the next entry. A single result object is reused for every query
 * against that table, which keeps one-query tests terse while still letting
 * multi-query flows (e.g. saveAttendance creating a session) queue a second
 * response.
 */
type QueryResult = { data: unknown; error: { message: string } | null };

const ok = (data: unknown): QueryResult => ({ data, error: null });

function makeDb(tables: Record<string, QueryResult | QueryResult[]>): SupabaseClient {
  const queues = new Map<string, QueryResult[]>();
  for (const [table, cfg] of Object.entries(tables)) {
    queues.set(table, Array.isArray(cfg) ? [...cfg] : [cfg]);
  }

  const next = (table: string): QueryResult => {
    const queue = queues.get(table) ?? [];
    return queue.length > 0 ? (queue.shift() as QueryResult) : ok(null);
  };

  function builder(table: string): Record<string, unknown> {
    const b = {
      from: (t: string) => builder(t),
      select: () => builder(table),
      eq: () => builder(table),
      in: () => builder(table),
      insert: () => builder(table),
      update: () => builder(table),
      maybeSingle: () => Promise.resolve(next(table)),
      single: () => Promise.resolve(next(table)),
      upsert: () => Promise.resolve({ error: null }),
    };
    // Allow `await db.from(...).select().eq()` style list queries.
    return Object.assign(b as object, {
      then: (
        resolve: (value: QueryResult) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => Promise.resolve(next(table)).then(resolve, reject),
    });
  }

  return { from: (t: string) => builder(t) } as unknown as SupabaseClient;
}

const ACCOUNT_ID = 'acc-1';
const BATCH_ID = 'batch-1';
const DATE = '2023-08-15';
const ADMISSION_ID = '11111111-1111-4111-8111-111111111111';

const validRecord = {
  admission_id: ADMISSION_ID,
  status: 'present' as const,
};

describe('saveAttendance', () => {
  it('creates a new session and returns its id', async () => {
    const db = makeDb({
      batches: ok({ id: BATCH_ID }),
      admissions: ok([{ id: ADMISSION_ID }]),
      attendance_sessions: [ok(null), ok({ id: 'session-new' })],
    });

    const result = await saveAttendance(db, ACCOUNT_ID, BATCH_ID, DATE, [validRecord]);

    expect(result).toEqual({ sessionId: 'session-new' });
  });

  it('reuses an existing session instead of inserting another', async () => {
    const db = makeDb({
      batches: ok({ id: BATCH_ID }),
      admissions: ok([{ id: ADMISSION_ID }]),
      attendance_sessions: ok({ id: 'session-existing' }),
    });

    const result = await saveAttendance(db, ACCOUNT_ID, BATCH_ID, DATE, [validRecord]);

    expect(result).toEqual({ sessionId: 'session-existing' });
  });

  it('throws AttendanceNotFoundError when the batch does not exist', async () => {
    const db = makeDb({ batches: ok(null) });

    await expect(
      saveAttendance(db, ACCOUNT_ID, 'batch-nonexistent', DATE, [validRecord]),
    ).rejects.toThrow(AttendanceNotFoundError);
  });

  it('throws AttendanceValidationError when an admission is not part of the batch', async () => {
    const db = makeDb({
      batches: ok({ id: BATCH_ID }),
      admissions: ok([]),
    });

    await expect(
      saveAttendance(db, ACCOUNT_ID, BATCH_ID, DATE, [validRecord]),
    ).rejects.toThrow(AttendanceValidationError);
  });

  it('throws AttendanceValidationError for an invalid date before touching the database', async () => {
    const db = makeDb({});

    await expect(
      saveAttendance(db, ACCOUNT_ID, BATCH_ID, 'not-a-date', [validRecord]),
    ).rejects.toThrow(AttendanceValidationError);
  });

  it('throws AttendanceValidationError when an admission_id is duplicated', async () => {
    const db = makeDb({});

    await expect(
      saveAttendance(db, ACCOUNT_ID, BATCH_ID, DATE, [validRecord, validRecord]),
    ).rejects.toThrow(/duplicate admission_id/);
  });
});

describe('getRosterWithAttendance', () => {
  it('returns explicit admission vs attendance fields from saved records', async () => {
    const admittedId = '22222222-2222-4222-8222-222222222222';
    const cancelledId = '33333333-3333-4333-8333-333333333333';
    const db = makeDb({
      batches: ok({ id: BATCH_ID }),
      admissions: ok([
        {
          id: ADMISSION_ID,
          status: 'admitted',
          contact: { name: 'Aarav Sharma', phone: '+91 98765 43210' },
        },
        {
          id: admittedId,
          status: 'admitted',
          contact: { name: 'Diya Patel', phone: '+91 90000 11111' },
        },
        { id: cancelledId, status: 'cancelled', contact: null },
      ]),
      attendance_sessions: ok({ id: 'session-1' }),
      attendance_records: ok([
        { admission_id: ADMISSION_ID, status: 'absent' },
        { admission_id: admittedId, status: 'late' },
      ]),
    });

    const { roster } = await getRosterWithAttendance(db, ACCOUNT_ID, BATCH_ID, DATE);

    expect(roster).toHaveLength(3);

    // Saved attendance wins, and the admission lifecycle status
    // survives alongside it as a separate field.
    expect(roster[0]).toEqual({
      admission_id: ADMISSION_ID,
      admission_status: 'admitted',
      student_name: 'Aarav Sharma',
      student_phone: '+91 98765 43210',
      attendance_status: 'absent',
      pending: false,
    });
    expect(roster[1]).toMatchObject({
      admission_id: admittedId,
      admission_status: 'admitted',
      student_name: 'Diya Patel',
      attendance_status: 'late',
    });

    // The two meanings live in distinct fields — the ambiguous shared
    // `status` key is gone entirely.
    for (const row of roster) {
      expect(row).toHaveProperty('admission_status');
      expect(row).toHaveProperty('attendance_status');
      expect(row).not.toHaveProperty('status');
    }

    // Admissions without a saved record default to "present";
    // lifecycle status (even 'cancelled') is still preserved. Phase 15:
    // they are also flagged `pending: true` (no record yet) and are
    // never auto-converted to absent.
    expect(roster[2]).toMatchObject({
      admission_id: cancelledId,
      admission_status: 'cancelled',
      attendance_status: 'present',
      student_name: null,
      student_phone: null,
      pending: true,
    });
  });

  it('throws AttendanceNotFoundError when the batch does not exist', async () => {
    const db = makeDb({ batches: ok(null) });

    await expect(
      getRosterWithAttendance(db, ACCOUNT_ID, 'batch-nonexistent', DATE),
    ).rejects.toThrow(AttendanceNotFoundError);
  });

  it('throws AttendanceValidationError for an invalid date', async () => {
    const db = makeDb({});

    await expect(
      getRosterWithAttendance(db, ACCOUNT_ID, BATCH_ID, '2023-13-45'),
    ).rejects.toThrow(AttendanceValidationError);
  });
});

describe('getStudentHistory', () => {
  it('returns history rows joined with their session dates', async () => {
    const db = makeDb({
      admissions: ok({ id: ADMISSION_ID }),
      attendance_records: ok([
        { session_id: 'session-1', status: 'absent', marked_at: '2023-08-15T10:00:00Z' },
      ]),
      attendance_sessions: ok([{ id: 'session-1', attendance_date: DATE }]),
    });

    const history = await getStudentHistory(db, ACCOUNT_ID, ADMISSION_ID);

    expect(Array.isArray(history)).toBe(true);
    expect(history[0]).toEqual({
      session_date: DATE,
      status: 'absent',
      marked_at: '2023-08-15T10:00:00Z',
    });
  });

  it('returns an empty array when the student has no records', async () => {
    const db = makeDb({
      admissions: ok({ id: ADMISSION_ID }),
      attendance_records: ok([]),
      attendance_sessions: ok([]),
    });

    const history = await getStudentHistory(db, ACCOUNT_ID, ADMISSION_ID);

    expect(history).toEqual([]);
  });

  it('throws AttendanceNotFoundError when the admission does not exist', async () => {
    const db = makeDb({ admissions: ok(null) });

    await expect(getStudentHistory(db, ACCOUNT_ID, ADMISSION_ID)).rejects.toThrow(
      AttendanceNotFoundError,
    );
  });
});

describe('findSession', () => {
  it('returns the session matched by account, batch and date', async () => {
    const db = makeDb({
      attendance_sessions: ok({
        id: 'session-1',
        account_id: ACCOUNT_ID,
        batch_id: BATCH_ID,
        attendance_date: DATE,
      }),
    });

    const session = await findSession(db, ACCOUNT_ID, BATCH_ID, DATE);

    expect(session).toHaveProperty('id', 'session-1');
  });

  it('returns null when no session exists', async () => {
    const db = makeDb({ attendance_sessions: ok(null) });

    const session = await findSession(db, ACCOUNT_ID, BATCH_ID, DATE);

    expect(session).toBeNull();
  });
});

