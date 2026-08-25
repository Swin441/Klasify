// ============================================================
// Unit tests for src/lib/fees/ui.ts — pure display helpers.
// ============================================================

import { describe, expect, it } from 'vitest';
import type { PaymentRow } from './service';
import {
  paymentMethodBadgeClass,
  paymentMethodLabel,
  sortPaymentsDesc,
} from './ui';

function row(overrides: Partial<PaymentRow> = {}): PaymentRow {
  return {
    id: 'p-1',
    account_id: 'acc-1',
    admission_id: '11111111-1111-4111-8111-111111111111',
    amount: 1000,
    payment_date: '2026-08-01',
    payment_method: 'cash',
    reference_number: null,
    notes: null,
    created_at: '2026-08-01T09:00:00Z',
    ...overrides,
  };
}

describe('paymentMethodLabel', () => {
  it('maps every supported method to an Indian-market label', () => {
    expect(paymentMethodLabel('cash')).toBe('Cash');
    expect(paymentMethodLabel('upi')).toBe('UPI');
    expect(paymentMethodLabel('bank_transfer')).toBe('Bank Transfer');
    expect(paymentMethodLabel('card')).toBe('Card');
    expect(paymentMethodLabel('other')).toBe('Other');
  });

  it('falls back to Other for unknown values instead of crashing', () => {
    expect(paymentMethodLabel('paypal')).toBe('Other');
    expect(paymentMethodLabel(undefined)).toBe('Other');
  });
});

describe('paymentMethodBadgeClass', () => {
  it('gives every method a style and unknown values the neutral one', () => {
    for (const method of ['cash', 'upi', 'bank_transfer', 'card'] as const) {
      expect(paymentMethodBadgeClass(method)).toContain('border-');
    }
    const neutral = paymentMethodBadgeClass('other');
    expect(paymentMethodBadgeClass('unknown-method')).toBe(neutral);
    expect(paymentMethodBadgeClass(null)).toBe(neutral);
  });
});

describe('sortPaymentsDesc', () => {
  it('orders newest payment date first regardless of input order', () => {
    const input = [
      row({ id: 'old', payment_date: '2026-08-01' }),
      row({ id: 'new', payment_date: '2026-08-24' }),
      row({ id: 'mid', payment_date: '2026-08-10' }),
    ];

    const sorted = sortPaymentsDesc(input);

    expect(sorted.map((r) => r.id)).toEqual(['new', 'mid', 'old']);
  });

  it('tie-breaks same-day payments by created_at (insertion) order', () => {
    const input = [
      row({
        id: 'second-of-day',
        payment_date: '2026-08-24',
        created_at: '2026-08-24T15:00:00Z',
      }),
      row({
        id: 'first-of-day',
        payment_date: '2026-08-24',
        created_at: '2026-08-24T09:00:00Z',
      }),
    ];

    const sorted = sortPaymentsDesc(input);

    expect(sorted.map((r) => r.id)).toEqual(['second-of-day', 'first-of-day']);
  });

  it('returns a new array and never mutates the input', () => {
    const input = [
      row({ id: 'a', payment_date: '2026-08-01' }),
      row({ id: 'b', payment_date: '2026-08-02' }),
    ];
    const snapshot = [...input];

    const sorted = sortPaymentsDesc(input);

    expect(sorted).not.toBe(input);
    expect(input).toEqual(snapshot);
    expect(sorted.map((r) => r.id)).toEqual(['b', 'a']);
  });

  it('handles an empty list', () => {
    expect(sortPaymentsDesc([])).toEqual([]);
  });
});