// ============================================================
// Unit tests for src/lib/fees/validation.ts — pure validators,
// mirroring migration 044 CHECK constraints.
// ============================================================

import { describe, expect, it } from 'vitest';
import {
  AMOUNT_MAX,
  NOTES_MAX,
  PAYMENT_METHODS_LIST,
  REFERENCE_NUMBER_MAX,
  validateAdmissionId,
  validateAmount,
  validateNotes,
  validatePaymentDate,
  validatePaymentMethod,
  validateRecordPaymentInput,
  validateReferenceNumber,
} from './validation';

const VALID_UUID = '11111111-1111-4111-8111-111111111111';

describe('validateAmount', () => {
  it('accepts positive numbers and clean numeric strings', () => {
    expect(validateAmount(500)).toBeNull();
    expect(validateAmount(0.5)).toBeNull();
    expect(validateAmount('1500')).toBeNull();
    expect(validateAmount(' 2499.99 ')).toBeNull();
  });

  it('rejects a missing amount', () => {
    expect(validateAmount(undefined)).toMatch(/required/);
    expect(validateAmount(null)).toMatch(/required/);
    expect(validateAmount('')).toMatch(/required/);
  });

  it('rejects zero', () => {
    expect(validateAmount(0)).toMatch(/greater than zero/);
    expect(validateAmount('0.00')).toMatch(/greater than zero/);
  });

  it('rejects negative amounts', () => {
    expect(validateAmount(-1)).toMatch(/greater than zero/);
    expect(validateAmount('-50')).toMatch(/greater than zero/);
  });

  it('rejects non-numeric values', () => {
    expect(validateAmount('abc')).toMatch(/must be a number/);
    expect(validateAmount(Number.NaN)).toMatch(/must be a number/);
  });

  it('rejects more than two decimal places', () => {
    expect(validateAmount(10.999)).toMatch(/two decimal places/);
  });

  it('rejects amounts beyond NUMERIC(12,2)', () => {
    expect(validateAmount(AMOUNT_MAX + 0.01)).toMatch(/too large/);
  });
});

describe('validatePaymentDate', () => {
  it('accepts a valid ISO date', () => {
    expect(validatePaymentDate('2026-08-24')).toBeNull();
  });

  it('rejects a missing date when required', () => {
    expect(validatePaymentDate(undefined)).toMatch(/required/);
    expect(validatePaymentDate('')).toMatch(/required/);
  });

  it('allows an empty date when not required', () => {
    expect(validatePaymentDate('', false)).toBeNull();
    expect(validatePaymentDate(undefined, false)).toBeNull();
  });

  it('rejects malformed formats', () => {
    expect(validatePaymentDate('24-08-2026')).toMatch(/YYYY-MM-DD/);
    expect(validatePaymentDate('2026/08/24')).toMatch(/YYYY-MM-DD/);
    expect(validatePaymentDate(12345)).toMatch(/must be a string/);
  });

  it('rejects impossible calendar dates', () => {
    expect(validatePaymentDate('2026-02-30')).toMatch(/valid date/);
    expect(validatePaymentDate('2026-13-01')).toMatch(/valid date/);
  });
});

describe('validatePaymentMethod', () => {
  it('accepts every supported Indian-market method', () => {
    for (const method of PAYMENT_METHODS_LIST) {
      expect(validatePaymentMethod(method)).toBeNull();
    }
  });

  it('rejects a missing method', () => {
    expect(validatePaymentMethod(undefined)).toMatch(/required/);
    expect(validatePaymentMethod(null)).toMatch(/required/);
  });

  it('rejects unknown methods (strict domain)', () => {
    expect(validatePaymentMethod('paypal')).toMatch(/must be one of/);
    expect(validatePaymentMethod('CASH')).toMatch(/must be one of/);
  });
});

describe('validateReferenceNumber / validateNotes', () => {
  it('treats empty as absent', () => {
    expect(validateReferenceNumber(null)).toBeNull();
    expect(validateReferenceNumber('')).toBeNull();
    expect(validateNotes('')).toBeNull();
  });

  it('enforces the DB length limits', () => {
    expect(
      validateReferenceNumber('r'.repeat(REFERENCE_NUMBER_MAX)),
    ).toBeNull();
    expect(
      validateReferenceNumber('r'.repeat(REFERENCE_NUMBER_MAX + 1)),
    ).toMatch(new RegExp(String(REFERENCE_NUMBER_MAX)));
    expect(validateNotes('n'.repeat(NOTES_MAX))).toBeNull();
    expect(validateNotes('n'.repeat(NOTES_MAX + 1))).toMatch(
      new RegExp(String(NOTES_MAX)),
    );
  });
});

describe('validateAdmissionId', () => {
  it('accepts a valid UUID', () => {
    expect(validateAdmissionId(VALID_UUID)).toBeNull();
  });

  it('rejects anything else', () => {
    expect(validateAdmissionId('not-a-uuid')).toMatch(/UUID|required/);
    expect(validateAdmissionId(undefined)).toMatch(/required/);
  });
});

describe('validateRecordPaymentInput', () => {
  const base = {
    amount: 1000,
    payment_method: 'upi',
    payment_date: '2026-08-24',
  };

  it('accepts a complete payload', () => {
    expect(validateRecordPaymentInput(base)).toBeNull();
  });

  it('accepts an empty non-object payload report for arrays/null', () => {
    expect(validateRecordPaymentInput(null)).toMatch(/missing/);
    expect(validateRecordPaymentInput([base])).toMatch(/missing/);
  });

  it('surfaces the first failing field', () => {
    expect(
      validateRecordPaymentInput({ ...base, amount: -5 }),
    ).toMatch(/greater than zero/);
    expect(
      validateRecordPaymentInput({ ...base, payment_date: 'oops' }),
    ).toMatch(/YYYY-MM-DD/);
    expect(
      validateRecordPaymentInput({ amount: 10, payment_method: 'crypto' }),
    ).toMatch(/must be one of/);
  });

  it('ignores absent optional fields', () => {
    expect(validateRecordPaymentInput(base)).toBeNull();
  });
});