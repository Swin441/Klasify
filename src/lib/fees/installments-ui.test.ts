import { describe, expect, it } from 'vitest';
import {
  getInstallmentDisplayStatus,
  getNextDueInstallment,
  INSTALLMENT_STATUS_META,
} from './installments-ui';

const TODAY = new Date(2026, 8, 6); // 2026-09-06 (local)

describe('getInstallmentDisplayStatus', () => {
  it('returns paid for paid installments even when past due', () => {
    expect(getInstallmentDisplayStatus({ status: 'paid', due_date: '2026-09-01' }, TODAY)).toBe('paid');
  });

  it('returns partially_paid for partial installments regardless of due date', () => {
    expect(getInstallmentDisplayStatus({ status: 'partial', due_date: '2026-09-01' }, TODAY)).toBe('partially_paid');
    expect(getInstallmentDisplayStatus({ status: 'partial', due_date: '2026-09-15' }, TODAY)).toBe('partially_paid');
  });

  it('returns overdue for pending installments with a past due date', () => {
    expect(getInstallmentDisplayStatus({ status: 'pending', due_date: '2026-09-05' }, TODAY)).toBe('overdue');
  });

  it('returns due_today when the due date is today', () => {
    expect(getInstallmentDisplayStatus({ status: 'pending', due_date: '2026-09-06' }, TODAY)).toBe('due_today');
  });

  it('returns upcoming for future due dates', () => {
    expect(getInstallmentDisplayStatus({ status: 'pending', due_date: '2026-09-15' }, TODAY)).toBe('upcoming');
  });

  it('returns upcoming for invalid or missing due dates', () => {
    expect(getInstallmentDisplayStatus({ status: 'pending', due_date: 'not-a-date' }, TODAY)).toBe('upcoming');
    expect(getInstallmentDisplayStatus({ status: 'pending', due_date: '' }, TODAY)).toBe('upcoming');
  });

  it('treats unknown stored statuses like pending (date-derived)', () => {
    expect(getInstallmentDisplayStatus({ status: 'unknown', due_date: '2026-09-05' }, TODAY)).toBe('overdue');
  });
});

describe('INSTALLMENT_STATUS_META', () => {
  it('has a non-empty label for every display status', () => {
    (Object.keys(INSTALLMENT_STATUS_META) as Array<keyof typeof INSTALLMENT_STATUS_META>).forEach((key) => {
      expect(INSTALLMENT_STATUS_META[key].label.length).toBeGreaterThan(0);
      expect(INSTALLMENT_STATUS_META[key].badgeClass.length).toBeGreaterThan(0);
    });
  });
});

describe('getNextDueInstallment', () => {
  const inst = (n: number, due: string, status: string) => ({
    installment_number: n,
    due_date: due,
    status,
  });

  it('returns null for an empty list', () => {
    expect(getNextDueInstallment([])).toBeNull();
  });

  it('returns null when every installment is paid', () => {
    expect(getNextDueInstallment([inst(1, '2026-09-01', 'paid'), inst(2, '2026-12-01', 'paid')])).toBeNull();
  });

  it('skips paid installments and returns the earliest open one', () => {
    const next = getNextDueInstallment([
      inst(1, '2026-09-01', 'paid'),
      inst(3, '2027-03-01', 'pending'),
      inst(2, '2026-12-01', 'partial'),
    ]);
    expect(next?.installment_number).toBe(2);
  });

  it('breaks ties on due date with installment number', () => {
    const next = getNextDueInstallment([
      inst(2, '2026-12-01', 'pending'),
      inst(1, '2026-12-01', 'pending'),
    ]);
    expect(next?.installment_number).toBe(1);
  });
});
