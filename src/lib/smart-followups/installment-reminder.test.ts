// ============================================================
// Installment reminder evaluator tests — Phase 2B Step 2.
//
// The evaluator is PURE: no database, no clock, no messaging. Every
// test pins deterministic date-state behaviour that the future daily
// IST cron and payment-event hook will both rely on: calendar-day
// windows, paise-safe remaining amounts, threshold boundaries and
// validation contract violations.
// ============================================================

import { describe, expect, it } from 'vitest';

import {
  InstallmentReminderValidationError,
  diffCalendarDays,
  evaluateInstallmentReminder,
  installmentReminderDedupeKey,
  parseDateOnlyToUtcMs,
  type InstallmentReminderInput,
} from './installment-reminder';

const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ADMISSION = '11111111-1111-4111-8111-111111111111';
const INSTALLMENT = '22222222-2222-4222-8222-222222222222';

/** A valid unpaid input due exactly N days after the as-of date. */
function inputDueIn(days: number, overrides: Record<string, unknown> = {}) {
  const asOf = '2026-09-07';
  return {
    amount: 5000,
    amountPaid: 0,
    dueDate: shift(asOf, days),
    asOfDate: asOf,
    threshold: 3,
    ...overrides,
  };
}

/** Pure YYYY-MM-DD shift used to build fixtures (leap-safe). */
function shift(dateStr: string, days: number): string {
  const ms = parseDateOnlyToUtcMs(dateStr) + days * 86_400_000;
  const dt = new Date(ms);
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// ------------------------------------------------------------
// parseDateOnlyToUtcMs
// ------------------------------------------------------------

describe('parseDateOnlyToUtcMs', () => {
  it('parses to an exact UTC midnight anchor', () => {
    expect(parseDateOnlyToUtcMs('2026-09-07')).toBe(
      Date.UTC(2026, 8, 7),
    );
    expect(parseDateOnlyToUtcMs('2026-01-01')).toBe(Date.UTC(2026, 0, 1));
  });

  it('accepts leap days in leap years only', () => {
    expect(parseDateOnlyToUtcMs('2028-02-29')).toBe(Date.UTC(2028, 1, 29));
    expect(() => parseDateOnlyToUtcMs('2026-02-29')).toThrow(
      InstallmentReminderValidationError,
    );
  });

  it('rejects non-existent calendar dates', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '2026-00-10', '2026-09-31']) {
      expect(() => parseDateOnlyToUtcMs(bad)).toThrow(
        InstallmentReminderValidationError,
      );
    }
  });

  it('rejects malformed shapes, including timestamp strings', () => {
    for (const bad of [
      '2026/09/07',
      '07-09-2026',
      '2026-9-7',
      '2026-09-07T00:00:00Z',
      '2026-W36-1',
      '',
      '   ',
    ]) {
      expect(() => parseDateOnlyToUtcMs(bad)).toThrow(
        InstallmentReminderValidationError,
      );
    }
  });

  it('rejects non-string input with a typed error', () => {
    for (const bad of [123, null, undefined, new Date(), true]) {
      expect(() => parseDateOnlyToUtcMs(bad as unknown as string)).toThrow(
        InstallmentReminderValidationError,
      );
    }
  });

  it('tolerates surrounding whitespace but never partial dates', () => {
    expect(parseDateOnlyToUtcMs('  2026-09-07  ')).toBe(Date.UTC(2026, 8, 7));
  });
});

// ------------------------------------------------------------
// diffCalendarDays
// ------------------------------------------------------------

describe('diffCalendarDays', () => {
  it('computes exact whole-day differences across boundaries', () => {
    expect(diffCalendarDays('2026-09-07', '2026-09-08')).toBe(1);
    expect(diffCalendarDays('2026-09-07', '2026-09-07')).toBe(0);
    expect(diffCalendarDays('2026-09-08', '2026-09-07')).toBe(-1);
    expect(diffCalendarDays('2026-09-30', '2026-10-01')).toBe(1);
    expect(diffCalendarDays('2026-12-31', '2027-01-01')).toBe(1);
    // Leap vs non-leap February.
    expect(diffCalendarDays('2028-02-28', '2028-03-01')).toBe(2);
    expect(diffCalendarDays('2026-02-28', '2026-03-01')).toBe(1);
    expect(diffCalendarDays('2026-01-01', '2027-01-01')).toBe(365);
  });

  it('is timezone-immune: UTC-midnight anchors, never local getters', () => {
    // new Date('2026-09-07').getDate() shifts in negative-offset
    // timezones; day arithmetic here must never reproduce that bug.
    expect(diffCalendarDays('2026-09-07', '2026-10-07')).toBe(30);
  });

  it('throws on malformed or non-existent input', () => {
    expect(() => diffCalendarDays('2026-02-30', '2026-03-02')).toThrow(
      InstallmentReminderValidationError,
    );
    expect(() => diffCalendarDays('2026-09-07', 'garbage')).toThrow(
      InstallmentReminderValidationError,
    );
  });
});

// ------------------------------------------------------------
// installmentReminderDedupeKey
// ------------------------------------------------------------

describe('installmentReminderDedupeKey', () => {
  it('builds the documented five-part key', () => {
    expect(
      installmentReminderDedupeKey(
        ACCOUNT,
        ADMISSION,
        INSTALLMENT,
        '2026-09-07',
      ),
    ).toBe(
      `installment_reminder:${ACCOUNT}:${ADMISSION}:${INSTALLMENT}:2026-09-07`,
    );
  });

  it('the as-of date IS the dedupe window', () => {
    const sameDay = installmentReminderDedupeKey(
      ACCOUNT,
      ADMISSION,
      INSTALLMENT,
      '2026-09-07',
    );
    // Re-evaluating on the same IST calendar day yields an identical
    // key, so repeated runs can never re-fire...
    expect(
      installmentReminderDedupeKey(
        ACCOUNT,
        ADMISSION,
        INSTALLMENT,
        '2026-09-07',
      ),
    ).toBe(sameDay);
    // ...while any later calendar day derives a fresh key (due-soon,
    // due-today and overdue may each remind on their own day).
    expect(
      installmentReminderDedupeKey(
        ACCOUNT,
        ADMISSION,
        INSTALLMENT,
        '2026-09-08',
      ),
    ).not.toBe(sameDay);
  });
});

// ------------------------------------------------------------
// evaluateInstallmentReminder — date-state windows
// ------------------------------------------------------------

describe('evaluateInstallmentReminder — windows (#Step2)', () => {
  it('marks every unpaid day from tomorrow up to the threshold as due_soon', () => {
    for (const days of [1, 2, 3]) {
      const evaluation = evaluateInstallmentReminder(inputDueIn(days));
      expect(evaluation).toMatchObject({
        eligible: true,
        state: 'due_soon',
        daysUntilDue: days,
        daysOverdue: 0,
        remainingAmount: 5000,
      });
    }
  });

  it('the threshold day itself is inside the window; one day past it is not', () => {
    // threshold = 3 → due in 3 days is the last eligible due_soon day.
    expect(evaluateInstallmentReminder(inputDueIn(3)).eligible).toBe(true);
    const outside = evaluateInstallmentReminder(inputDueIn(4));
    expect(outside).toMatchObject({
      eligible: false,
      state: null,
      daysUntilDue: 4,
      daysOverdue: 0,
      remainingAmount: 5000,
    });
  });

  it('due today is its own state, distinct from due_soon and overdue', () => {
    expect(evaluateInstallmentReminder(inputDueIn(0))).toMatchObject({
      eligible: true,
      state: 'due_today',
      daysUntilDue: 0,
      daysOverdue: 0,
    });
  });

  it('any day past due is overdue with no upper bound', () => {
    expect(evaluateInstallmentReminder(inputDueIn(-1))).toMatchObject({
      eligible: true,
      state: 'overdue',
      daysUntilDue: -1,
      daysOverdue: 1,
    });
    expect(evaluateInstallmentReminder(inputDueIn(-30))).toMatchObject({
      eligible: true,
      state: 'overdue',
      daysOverdue: 30,
    });
    // Far-past-due installments never fall out of the window.
    expect(evaluateInstallmentReminder(inputDueIn(-400)).state).toBe('overdue');
  });

  it('threshold = 1 keeps only tomorrow, today and past days eligible', () => {
    expect(evaluateInstallmentReminder(inputDueIn(1, { threshold: 1 })).state)
      .toBe('due_soon');
    expect(evaluateInstallmentReminder(inputDueIn(2, { threshold: 1 })).eligible)
      .toBe(false);
  });

  it('ignores the stored fee_installments.status entirely (#source-of-truth)', () => {
    // A stale DB status must never suppress or fake eligibility — the
    // date/money inputs are the only source of truth.
    expect(
      evaluateInstallmentReminder(
        inputDueIn(-5, { status: 'paid' }) as InstallmentReminderInput,
      ).state,
    ).toBe('overdue');
    expect(
      evaluateInstallmentReminder(
        inputDueIn(2, { status: 'overdue' }) as InstallmentReminderInput,
      ).state,
    ).toBe('due_soon');
  });
});

// ------------------------------------------------------------
// evaluateInstallmentReminder — money correctness
// ------------------------------------------------------------

describe('evaluateInstallmentReminder — money (#Step2)', () => {
  it('computes remaining as max(0, amount - amount_paid) for partial payments', () => {
    const evaluation = evaluateInstallmentReminder(
      inputDueIn(2, { amountPaid: 1250.5 }),
    );
    expect(evaluation).toMatchObject({
      eligible: true,
      state: 'due_soon',
      remainingAmount: 3749.5,
    });
  });

  it('is paise-safe: binary float noise never creates or destroys a reminder', () => {
    // 5000.10 - 4999.99 = 0.11000000000001364 in IEEE-754 — must round
    // to exactly 0.11; 0.3 - 0.1 = 0.19999999999999998 → 0.2.
    expect(
      evaluateInstallmentReminder(
        inputDueIn(0, { amount: 5000.1, amountPaid: 4999.99 }),
      ).remainingAmount,
    ).toBe(0.11);
    expect(
      evaluateInstallmentReminder(
        inputDueIn(0, { amount: 0.3, amountPaid: 0.1 }),
      ).remainingAmount,
    ).toBe(0.2);
  });

  it('a fully allocated/paid installment is NEVER eligible — even overdue', () => {
    for (const amountPaid of [5000, 6000]) {
      const evaluation = evaluateInstallmentReminder(
        inputDueIn(-3, { amountPaid }),
      );
      expect(evaluation).toMatchObject({
        eligible: false,
        state: null,
        daysOverdue: 3,
        remainingAmount: 0,
      });
    }
  });

  it('reports the clamped remaining even when outside every window', () => {
    const evaluation = evaluateInstallmentReminder(
      inputDueIn(10, { amountPaid: 1 }),
    );
    expect(evaluation.remainingAmount).toBe(4999);
    expect(evaluation.eligible).toBe(false);
    expect(evaluation.state).toBeNull();
  });
});

// ------------------------------------------------------------
// evaluateInstallmentReminder — validation contract
// ------------------------------------------------------------

describe('evaluateInstallmentReminder — validation (#Step2)', () => {
  it('rejects a non-object input', () => {
    for (const bad of [null, undefined, 42, 'x']) {
      expect(() =>
        evaluateInstallmentReminder(bad as unknown as InstallmentReminderInput),
      ).toThrow(InstallmentReminderValidationError);
    }
  });

  it('enforces the same 1..99 whole-number threshold as the settings UI', () => {
    for (const bad of [0, 100, 3.5, NaN, Infinity, true, null, 'abc', '']) {
      expect(() =>
        evaluateInstallmentReminder(
          inputDueIn(2, { threshold: bad as unknown as number }),
        ),
      ).toThrow(InstallmentReminderValidationError);
    }
  });

  it('accepts a numeric-string threshold through the shared validator', () => {
    expect(
      evaluateInstallmentReminder(inputDueIn(2, { threshold: '3' })).state,
    ).toBe('due_soon');
  });

  it('rejects negative, non-finite or non-numeric money fields', () => {
    for (const bad of [-1, NaN, Infinity, '5000', null]) {
      expect(() =>
        evaluateInstallmentReminder(
          inputDueIn(2, { amount: bad as unknown as number }),
        ),
      ).toThrow(InstallmentReminderValidationError);
      expect(() =>
        evaluateInstallmentReminder(
          inputDueIn(2, { amountPaid: bad as unknown as number }),
        ),
      ).toThrow(InstallmentReminderValidationError);
    }
  });

  it('rejects malformed or non-existent dates in either field', () => {
    for (const bad of [
      '2026-02-30',
      '2026/09/07',
      '2026-9-7',
      '',
      'abc',
      7,
      null,
    ]) {
      expect(() =>
        evaluateInstallmentReminder(
          inputDueIn(2, { dueDate: bad as unknown as string }),
        ),
      ).toThrow(InstallmentReminderValidationError);
      expect(() =>
        evaluateInstallmentReminder(
          inputDueIn(2, { asOfDate: bad as unknown as string }),
        ),
      ).toThrow(InstallmentReminderValidationError);
    }
  });
});

// ------------------------------------------------------------
// Purity — the contract every future caller relies on
// ------------------------------------------------------------

describe('evaluateInstallmentReminder — purity (#Step2)', () => {
  it('is deterministic: the same input always yields a deep-equal result', () => {
    const input = inputDueIn(2, { amountPaid: 1000 });
    expect(evaluateInstallmentReminder(input)).toEqual(
      evaluateInstallmentReminder(input),
    );
  });

  it('never mutates its input and returns every documented field', () => {
    const input = inputDueIn(2, { amountPaid: 1000 });
    const snapshot = JSON.stringify(input);
    expect(evaluateInstallmentReminder(input)).toEqual({
      eligible: true,
      state: 'due_soon',
      dueDate: '2026-09-09',
      asOfDate: '2026-09-07',
      daysUntilDue: 2,
      daysOverdue: 0,
      remainingAmount: 4000,
    });
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});

