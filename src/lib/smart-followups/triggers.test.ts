// ============================================================
// Smart follow-ups trigger tests — integration-facing behaviour.
//
// The execution core (./service) is mocked so these tests assert the
// TRIGGER layer contract: which events fire which rules, the EXACT
// stable dedupe keys they derive from authoritative identifiers, and
// the conditions that must stay silent. Repeated evaluations must be
// indistinguishable (same keys) so the database's UNIQUE constraint
// can make them idempotent.
// ============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const { runRuleForAdmission, getStudentHistory, getStudentFeeSummary } =
  vi.hoisted(() => ({
    runRuleForAdmission: vi.fn(),
    getStudentHistory: vi.fn(),
    getStudentFeeSummary: vi.fn(),
  }));

vi.mock('./service', () => ({ runRuleForAdmission }));
vi.mock('../attendance/service', () => ({ getStudentHistory }));
vi.mock('../fees/service', () => ({ getStudentFeeSummary }));

import {
  evaluateAdmissionCreated,
  evaluateAttendanceSaved,
  evaluateExamResultsSaved,
  evaluateFeeStateChanged,
  evaluateLowAttendanceForStudents,
  LOW_ATTENDANCE_BUCKET_SIZE,
  LOW_ATTENDANCE_MIN_SESSIONS,
} from './triggers';
import {
  absenceDedupeKey,
  examResultDedupeKey,
  feeOutstandingDedupeKey,
  lowAttendanceDedupeKey,
  welcomeDedupeKey,
} from './triggers';

const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ADM = '11111111-1111-4111-8111-111111111111';
const ADM_B = '22222222-2222-4222-8222-222222222222';

/** Scripted account-rule lookups consumed in order by maybeSingle(). */
function makeDb(ruleResults: Array<Record<string, unknown>>) {
  let cursor = 0;
  const eqs: Array<{ column: string; value: unknown }> = [];
  const self: Record<string, unknown> = {
    select: () => self,
    eq: (column: string, value: unknown) => {
      eqs.push({ column, value });
      return self;
    },
    order: () => self,
    limit: () => self,
    maybeSingle: () =>
      Promise.resolve({
        // Each scripted entry IS the row payload — wrap it in the
        // Postgrest { data, error } envelope here.
        data: cursor < ruleResults.length ? ruleResults[cursor++] : null,
        error: null,
      }),
  };
  return {
    client: { from: () => self } as unknown as SupabaseClient,
    eqs,
  };
}

function historyOf(
  present: number,
  absent: number,
  late = 0,
): Array<{ session_date: string; status: string; marked_at: string }> {
  const rows = [];
  for (let i = 0; i < present; i += 1)
    rows.push({
      session_date: `2026-01-${String(i + 1).padStart(2, '0')}`,
      status: 'present',
      marked_at: '',
    });
  for (let i = 0; i < absent; i += 1)
    rows.push({
      session_date: `2026-02-${String(i + 1).padStart(2, '0')}`,
      status: 'absent',
      marked_at: '',
    });
  for (let i = 0; i < late; i += 1)
    rows.push({
      session_date: `2026-03-${String(i + 1).padStart(2, '0')}`,
      status: 'late',
      marked_at: '',
    });
  return rows;
}

beforeEach(() => {
  runRuleForAdmission.mockReset();
  getStudentHistory.mockReset();
  getStudentFeeSummary.mockReset();
});

describe('dedupe key builders (#11, #13, #14)', () => {
  it('derives every key from stable authoritative identifiers', () => {
    expect(absenceDedupeKey(ACCOUNT, ADM, 'sess-9')).toBe(
      `attendance_absent:${ACCOUNT}:${ADM}:sess-9`,
    );
    expect(lowAttendanceDedupeKey(ACCOUNT, ADM, 75, 8)).toBe(
      `low_attendance:${ACCOUNT}:${ADM}:t75:b8`,
    );
    expect(feeOutstandingDedupeKey(ACCOUNT, ADM, 1500)).toBe(
      `fee_outstanding:${ACCOUNT}:${ADM}:150000`,
    );
    expect(welcomeDedupeKey(ACCOUNT, ADM)).toBe(
      `admission_welcome:${ACCOUNT}:${ADM}`,
    );
    expect(examResultDedupeKey(ACCOUNT, ADM, 'exam-1')).toBe(
      `exam_result:${ACCOUNT}:${ADM}:exam-1`,
    );
    expect(LOW_ATTENDANCE_BUCKET_SIZE).toBe(5);
    expect(LOW_ATTENDANCE_MIN_SESSIONS).toBeGreaterThan(0);
  });

  it('keeps fee keys paise-stable so tiny float noise cannot re-fire', () => {
    expect(feeOutstandingDedupeKey(ACCOUNT, ADM, 1499.995)).toBe(
      feeOutstandingDedupeKey(ACCOUNT, ADM, 1500),
    );
  });
});

describe('evaluateAttendanceSaved (#16, #17)', () => {
  it('fires absence for absent students and sweeps low attendance for every touched student', async () => {
    const db = makeDb([
      { enabled: true }, // attendance_absent check
      { enabled: true }, // low_attendance enabled check
      { threshold: 75 }, // low_attendance threshold
    ]);
    // ADM: 2/5 attended = 40% → below 75. ADM_B: all present = healthy.
    getStudentHistory.mockImplementation(
      (_db: unknown, _a: string, id: string) =>
        id === ADM
          ? Promise.resolve(historyOf(2, 3))
          : Promise.resolve(historyOf(4, 0)),
    );
    runRuleForAdmission.mockResolvedValue({ outcome: 'created' });

    const evaluations = await evaluateAttendanceSaved(db.client, ACCOUNT, USER, {
      sessionId: 'sess-1',
      date: '2026-04-01',
      records: [
        { admission_id: ADM, status: 'absent' },
        { admission_id: ADM_B, status: 'present' },
      ],
    });

    const calls = runRuleForAdmission.mock.calls;
    expect(calls).toHaveLength(2);

    // Absence follow-up keyed by the SESSION — re-saving stays silent.
    expect(calls[0][3]).toMatchObject({
      ruleKey: 'attendance_absent',
      admissionId: ADM,
      dedupeKey: absenceDedupeKey(ACCOUNT, ADM, 'sess-1'),
      context: { session_id: 'sess-1', session_date: '2026-04-01' },
    });

    // Low attendance band for the absent student: 40% → bucket 8.
    expect(calls[1][3]).toMatchObject({
      ruleKey: 'low_attendance',
      admissionId: ADM,
      dedupeKey: lowAttendanceDedupeKey(ACCOUNT, ADM, 75, 8),
      context: expect.objectContaining({
        percentage: 40,
        threshold: 75,
        bucket: 8,
      }),
    });

    // Healthy student is skipped, never evaluated into a follow-up.
    const healthy = evaluations.find((e) => e.admissionId === ADM_B);
    expect(healthy?.result).toEqual({ outcome: 'skipped_healthy' });
  });

  it('never fires the absence rule when nobody is absent (#17)', async () => {
    const db = makeDb([
      { enabled: true },
      { enabled: true },
      { threshold: 75 },
    ]);
    getStudentHistory.mockResolvedValue(historyOf(4, 0));
    runRuleForAdmission.mockResolvedValue({ outcome: 'created' });

    await evaluateAttendanceSaved(db.client, ACCOUNT, USER, {
      sessionId: 'sess-2',
      date: '2026-04-02',
      records: [{ admission_id: ADM, status: 'present' }],
    });

    const ruleKeys = runRuleForAdmission.mock.calls.map(
      (c) => (c[3] as { ruleKey: string }).ruleKey,
    );
    expect(ruleKeys).not.toContain('attendance_absent');
    expect(ruleKeys).toEqual([]);
  });

  it('repeated identical saves derive IDENTICAL keys so the DB can dedupe (#12)', async () => {
    const db = makeDb([
      { enabled: true },
      { enabled: true },
      { threshold: 75 },
      { enabled: true },
      { enabled: true },
      { threshold: 75 },
    ]);
    getStudentHistory.mockResolvedValue(historyOf(2, 3));
    runRuleForAdmission.mockResolvedValue({ outcome: 'duplicate' });

    const params = {
      sessionId: 'sess-1',
      date: '2026-04-01',
      records: [{ admission_id: ADM, status: 'absent' }] as const,
    };
    await evaluateAttendanceSaved(db.client, ACCOUNT, USER, params);
    const firstCalls = JSON.stringify(
      runRuleForAdmission.mock.calls.map((c) => c[3]),
    );
    runRuleForAdmission.mockClear();
    await evaluateAttendanceSaved(db.client, ACCOUNT, USER, params);
    const secondCalls = JSON.stringify(
      runRuleForAdmission.mock.calls.map((c) => c[3]),
    );

    expect(secondCalls).toBe(firstCalls);
  });
});

describe('low attendance evaluation (#18, #19)', () => {
  it('honours the configured threshold instead of the default', async () => {
    const db = makeDb([{ enabled: true }, { threshold: 60 }]);
    getStudentHistory.mockResolvedValue(historyOf(2, 2)); // 50%
    runRuleForAdmission.mockResolvedValue({ outcome: 'created' });

    const evaluations = await evaluateLowAttendanceForStudents(
      db.client,
      ACCOUNT,
      USER,
      [ADM],
    );

    expect(evaluations[0].result).toMatchObject({ outcome: 'created' });
    expect(runRuleForAdmission.mock.calls[0][3]).toMatchObject({
      dedupeKey: lowAttendanceDedupeKey(ACCOUNT, ADM, 60, 10),
      context: expect.objectContaining({ percentage: 50, threshold: 60 }),
    });
  });

  it('stays silent for healthy attendance (#19)', async () => {
    const db = makeDb([{ enabled: true }, { threshold: 75 }]);
    getStudentHistory.mockResolvedValue(historyOf(9, 1)); // 90%

    const evaluations = await evaluateLowAttendanceForStudents(
      db.client,
      ACCOUNT,
      USER,
      [ADM],
    );

    expect(evaluations[0].result).toEqual({ outcome: 'skipped_healthy' });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('requires a meaningful sample before alerting', async () => {
    const db = makeDb([{ enabled: true }, { threshold: 75 }]);
    getStudentHistory.mockResolvedValue(historyOf(0, 2)); // 0% but tiny sample

    const evaluations = await evaluateLowAttendanceForStudents(
      db.client,
      ACCOUNT,
      USER,
      [ADM],
    );

    expect(evaluations[0].result).toEqual({
      outcome: 'skipped_insufficient_history',
    });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('does nothing at all when the rule is disabled', async () => {
    const db = makeDb([{ enabled: false }]);
    getStudentHistory.mockResolvedValue(historyOf(0, 5));

    const evaluations = await evaluateLowAttendanceForStudents(
      db.client,
      ACCOUNT,
      USER,
      [ADM],
    );

    expect(evaluations[0].result).toEqual({ outcome: 'disabled' });
    expect(getStudentHistory).not.toHaveBeenCalled();
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });
});

describe('evaluateFeeStateChanged (#20, #21)', () => {
  it('fires the fee rule keyed by the exact outstanding balance (#20)', async () => {
    const db = makeDb([{ enabled: true }]);
    getStudentFeeSummary.mockResolvedValue({
      total_fee: 5000,
      total_paid: 3500,
      outstanding: 1500,
      payment_status: 'partial',
      payment_count: 1,
    });
    runRuleForAdmission.mockResolvedValue({ outcome: 'created' });

    const evaluation = await evaluateFeeStateChanged(
      db.client,
      ACCOUNT,
      USER,
      ADM,
    );

    expect(evaluation.result).toEqual({ outcome: 'created' });
    expect(runRuleForAdmission).toHaveBeenCalledTimes(1);
    expect(runRuleForAdmission.mock.calls[0][3]).toMatchObject({
      ruleKey: 'fee_outstanding',
      admissionId: ADM,
      dedupeKey: feeOutstandingDedupeKey(ACCOUNT, ADM, 1500),
      context: expect.objectContaining({
        outstanding: 1500,
        payment_status: 'partial',
      }),
    });
  });

  it('never fires when there is nothing outstanding (#21)', async () => {
    getStudentFeeSummary.mockResolvedValue({
      total_fee: 5000,
      total_paid: 5000,
      outstanding: 0,
      payment_status: 'paid',
      payment_count: 2,
    });

    const evaluation = await evaluateFeeStateChanged(
      // The zero-outstanding short-circuit must not touch the database.
      { from: () => { throw new Error('must not query'); } } as unknown as SupabaseClient,
      ACCOUNT,
      USER,
      ADM,
    );

    expect(evaluation.result).toEqual({ outcome: 'skipped_no_outstanding' });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('each real balance change derives a NEW key; identical states do not (#11)', async () => {
    getStudentFeeSummary
      .mockResolvedValueOnce({
        total_fee: 5000,
        total_paid: 3000,
        outstanding: 2000,
        payment_status: 'partial',
        payment_count: 1,
      })
      .mockResolvedValueOnce({
        total_fee: 5000,
        total_paid: 3500,
        outstanding: 1500,
        payment_status: 'partial',
        payment_count: 2,
      })
      .mockResolvedValueOnce({
        total_fee: 5000,
        total_paid: 3500,
        outstanding: 1500,
        payment_status: 'partial',
        payment_count: 3,
      });
    const db = makeDb([
      { enabled: true },
      { enabled: true },
      { enabled: true },
    ]);
    runRuleForAdmission.mockResolvedValue({ outcome: 'created' });

    await evaluateFeeStateChanged(db.client, ACCOUNT, USER, ADM);
    await evaluateFeeStateChanged(db.client, ACCOUNT, USER, ADM);
    const secondKey = (
      runRuleForAdmission.mock.calls[1][3] as { dedupeKey: string }
    ).dedupeKey;
    runRuleForAdmission.mockClear();
    await evaluateFeeStateChanged(db.client, ACCOUNT, USER, ADM);
    const thirdKey = (
      runRuleForAdmission.mock.calls[0][3] as { dedupeKey: string }
    ).dedupeKey;

    // Balance moved → new key. Balance unchanged → same key.
    expect(secondKey).toBe(feeOutstandingDedupeKey(ACCOUNT, ADM, 1500));
    expect(thirdKey).toBe(secondKey);
  });
});

describe('evaluateAdmissionCreated (#22)', () => {
  it('fires once per admission through the welcome key (#14, #22)', async () => {
    const db = makeDb([{ enabled: true }, { enabled: true }]);
    runRuleForAdmission.mockResolvedValue({ outcome: 'created' });

    await evaluateAdmissionCreated(db.client, ACCOUNT, USER, ADM);
    const firstArgs = JSON.stringify(runRuleForAdmission.mock.calls[0][3]);
    await evaluateAdmissionCreated(db.client, ACCOUNT, USER, ADM);

    expect(JSON.parse(firstArgs)).toMatchObject({
      ruleKey: 'admission_welcome',
      admissionId: ADM,
      dedupeKey: welcomeDedupeKey(ACCOUNT, ADM),
    });
    expect(JSON.stringify(runRuleForAdmission.mock.calls[1][3])).toBe(firstArgs);
  });

  it('stays disabled when the welcome rule is off', async () => {
    const db = makeDb([{ enabled: false }]);

    const evaluation = await evaluateAdmissionCreated(
      db.client,
      ACCOUNT,
      USER,
      ADM,
    );

    expect(evaluation.result).toEqual({ outcome: 'disabled' });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });
});

describe('evaluateExamResultsSaved (#13, #23)', () => {
  it('evaluates scored students only and keys by the exam event (#23)', async () => {
    const db = makeDb([{ enabled: true }]);
    runRuleForAdmission.mockResolvedValue({ outcome: 'created' });

    const evaluations = await evaluateExamResultsSaved(
      db.client,
      ACCOUNT,
      USER,
      {
        examEventId: 'exam-1',
        results: [
          { admissionId: ADM, absent: false },
          { admissionId: ADM_B, absent: true }, // absentees have no result to notify
          { admissionId: ADM, absent: false }, // duplicate row in same save
        ],
      },
    );

    expect(evaluations).toHaveLength(1); // absentees excluded, duplicates collapsed
    expect(runRuleForAdmission).toHaveBeenCalledTimes(1);
    expect(runRuleForAdmission.mock.calls[0][3]).toMatchObject({
      ruleKey: 'exam_result',
      admissionId: ADM,
      dedupeKey: examResultDedupeKey(ACCOUNT, ADM, 'exam-1'),
      context: { exam_event_id: 'exam-1' },
    });
  });

  it('re-saving the same exam produces IDENTICAL keys so re-saves stay silent (#13)', async () => {
    const db = makeDb([{ enabled: true }, { enabled: true }]);
    runRuleForAdmission.mockResolvedValue({ outcome: 'duplicate' });

    const params = {
      examEventId: 'exam-1',
      results: [{ admissionId: ADM, absent: false }] as const,
    };
    await evaluateExamResultsSaved(db.client, ACCOUNT, USER, params);
    const firstArgs = JSON.stringify(runRuleForAdmission.mock.calls[0][3]);
    await evaluateExamResultsSaved(db.client, ACCOUNT, USER, params);

    expect(JSON.stringify(runRuleForAdmission.mock.calls[1][3])).toBe(firstArgs);
  });

  it('returns disabled entries without evaluating when the rule is off', async () => {
    const db = makeDb([{ enabled: false }]);

    const evaluations = await evaluateExamResultsSaved(
      db.client,
      ACCOUNT,
      USER,
      { examEventId: 'exam-2', results: [{ admissionId: ADM, absent: false }] },
    );

    expect(evaluations[0].result).toEqual({ outcome: 'disabled' });
    expect(runRuleForAdmission).not.toHaveBeenCalled();
  });

  it('ignores an empty result set without touching the database', async () => {
    const evaluations = await evaluateExamResultsSaved(
      {
        from: () => {
          throw new Error('must not query');
        },
      } as unknown as SupabaseClient,
      ACCOUNT,
      USER,
      { examEventId: 'exam-3', results: [] },
    );
    expect(evaluations).toEqual([]);
  });
});
