import { describe, expect, it } from 'vitest';
import {
  computePaymentTotals,
  formatAdmissionDate,
  matchesAdmissionSearch,
} from './ui';

describe('formatAdmissionDate', () => {
  it('formats a date-only value from its parts (no timezone drift)', () => {
    // 2026-09-01 parsed as UTC midnight would render Aug 31 west of
    // UTC — the parts-based path must not.
    expect(formatAdmissionDate('2026-09-01')).toMatch(/Sep|September/);
    expect(formatAdmissionDate('2026-09-01')).toMatch(/2026/);
    expect(formatAdmissionDate('2026-09-01')).toMatch(/1\b/);
  });

  it('returns the dash placeholder for empty and invalid values', () => {
    expect(formatAdmissionDate(null)).toBe('—');
    expect(formatAdmissionDate('')).toBe('—');
    expect(formatAdmissionDate('not-a-date')).toBe('—');
  });
});

describe('matchesAdmissionSearch', () => {
  const row = {
    contact: { name: 'Aarav Sharma', phone: '+91 98765 43210' },
  };

  it('matches case-insensitively on the student name', () => {
    expect(matchesAdmissionSearch(row, 'aarav')).toBe(true);
    expect(matchesAdmissionSearch(row, 'SHARMA')).toBe(true);
  });

  it('ignores formatting when searching by phone digits', () => {
    expect(matchesAdmissionSearch(row, '98765')).toBe(true);
    expect(matchesAdmissionSearch(row, '43210')).toBe(true);
    expect(matchesAdmissionSearch(row, '99999')).toBe(false);
  });

  it('does not match short digit queries against names accidentally', () => {
    // "12" has <3 digits → treated as text, no name hit.
    expect(matchesAdmissionSearch(row, '12')).toBe(false);
  });

  it('matches everything for an empty query', () => {
    expect(matchesAdmissionSearch(row, '')).toBe(true);
    expect(matchesAdmissionSearch(row, '   ')).toBe(true);
  });

  it('tolerates missing contact data', () => {
    expect(matchesAdmissionSearch({ contact: null }, 'x')).toBe(false);
    expect(matchesAdmissionSearch({}, 'x')).toBe(false);
  });
});

describe('computePaymentTotals', () => {
  it('adds the entered amount to the current paid total', () => {
    const result = computePaymentTotals(10000, 4000, '2500');
    expect(result).toEqual({
      ok: true,
      newTotalPaid: 6500,
      balanceAfter: 3500,
    });
  });

  it('allows paying off the exact remaining balance', () => {
    const result = computePaymentTotals(10000, 8000, 2000);
    expect(result).toEqual({ ok: true, newTotalPaid: 10000, balanceAfter: 0 });
  });

  it('rejects overpayments before submission', () => {
    const result = computePaymentTotals(10000, 9000, '1500');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/exceeds/i);
  });

  it('rejects zero, negative, blank and non-numeric amounts', () => {
    for (const bad of ['', '  ', 'abc', '0', '-500']) {
      expect(computePaymentTotals(10000, 0, bad).ok).toBe(false);
    }
  });

  it('avoids binary-float drift at fractional amounts', () => {
    // 0.1 + 0.2 === 0.30000000000000004 natively; money math must not.
    const result = computePaymentTotals(100, 0.2, 0.1);
    expect(result).toEqual({
      ok: true,
      newTotalPaid: 0.3,
      balanceAfter: 99.7,
    });
  });
});
