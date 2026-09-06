// ============================================================
// Unit tests for src/lib/fees/installments-validation.ts — pure
// validators, mirroring migration 051 CHECK constraints.
// ============================================================

import { describe, expect, it } from 'vitest';
import {
  validateCreateInstallmentPlanInput,
  validateInstallmentAmount,
  validateInstallmentNumber,
  validateDueDate,
  validateAllocationInput,
  validateRecordInstallmentPaymentInput,
} from './installments-validation';

const VALID_UUID = '11111111-1111-4111-8111-111111111111';
const VALID_UUID_2 = '22222222-2222-4222-8222-222222222222';

describe('validateInstallmentNumber', () => {
  it('accepts positive integers', () => {
    expect(validateInstallmentNumber(1)).toBeNull();
    expect(validateInstallmentNumber(12)).toBeNull();
  });

  it('rejects zero and negative numbers', () => {
    expect(validateInstallmentNumber(0)).toMatch(/positive integer/);
    expect(validateInstallmentNumber(-1)).toMatch(/positive integer/);
  });

  it('rejects non-integers', () => {
    expect(validateInstallmentNumber(1.5)).toMatch(/positive integer/);
  });

  it('rejects missing values', () => {
    expect(validateInstallmentNumber(undefined)).toMatch(/required/);
    expect(validateInstallmentNumber(null)).toMatch(/required/);
  });
});

describe('validateInstallmentAmount', () => {
  it('accepts positive amounts', () => {
    expect(validateInstallmentAmount(40000)).toBeNull();
    expect(validateInstallmentAmount('40000')).toBeNull();
    expect(validateInstallmentAmount(40000.5)).toBeNull();
  });

  it('rejects zero and negative amounts', () => {
    expect(validateInstallmentAmount(0)).toMatch(/greater than zero/);
    expect(validateInstallmentAmount(-100)).toMatch(/greater than zero/);
  });

  it('rejects more than two decimal places', () => {
    expect(validateInstallmentAmount(10.999)).toMatch(/two decimal places/);
  });
});

describe('validateDueDate', () => {
  it('accepts valid ISO dates', () => {
    expect(validateDueDate('2026-09-15')).toBeNull();
    expect(validateDueDate('2026-12-15')).toBeNull();
  });

  it('rejects invalid dates', () => {
    expect(validateDueDate('2026-02-30')).toMatch(/valid date/);
    expect(validateDueDate('2026-13-01')).toMatch(/valid date/);
  });

  it('rejects malformed formats', () => {
    expect(validateDueDate('15-09-2026')).toMatch(/YYYY-MM-DD/);
  });
});

describe('validateCreateInstallmentPlanInput', () => {
  const validPlan = {
    installments: [
      { installment_number: 1, amount: 40000, due_date: '2026-09-15' },
      { installment_number: 2, amount: 40000, due_date: '2026-12-15' },
      { installment_number: 3, amount: 40000, due_date: '2027-03-15' },
    ],
  };

  it('accepts a valid plan where total equals total_fee', () => {
    expect(validateCreateInstallmentPlanInput(validPlan, 120000)).toBeNull();
  });

  it('rejects when total is lower than total_fee', () => {
    expect(validateCreateInstallmentPlanInput(validPlan, 130000)).toMatch(/must equal/);
  });

  it('rejects when total is higher than total_fee', () => {
    expect(validateCreateInstallmentPlanInput(validPlan, 110000)).toMatch(/must equal/);
  });

  it('rejects duplicate installment numbers', () => {
    const duplicate = {
      installments: [
        { installment_number: 1, amount: 60000, due_date: '2026-09-15' },
        { installment_number: 1, amount: 60000, due_date: '2026-12-15' },
      ],
    };
    expect(validateCreateInstallmentPlanInput(duplicate, 120000)).toMatch(/unique/);
  });

  it('rejects non-contiguous installment numbers', () => {
    const nonContiguous = {
      installments: [
        { installment_number: 1, amount: 60000, due_date: '2026-09-15' },
        { installment_number: 3, amount: 60000, due_date: '2026-12-15' },
      ],
    };
    expect(validateCreateInstallmentPlanInput(nonContiguous, 120000)).toMatch(/contiguous/);
  });

  it('rejects empty installments array', () => {
    expect(validateCreateInstallmentPlanInput({ installments: [] }, 120000)).toMatch(/at least one/);
  });
});

describe('validateAllocationInput', () => {
  it('accepts a valid allocation', () => {
    expect(validateAllocationInput({ installment_id: VALID_UUID, amount: 40000 })).toBeNull();
  });

  it('rejects missing installment_id', () => {
    expect(validateAllocationInput({ amount: 40000 })).toMatch(/required/);
  });

  it('rejects invalid UUID', () => {
    expect(validateAllocationInput({ installment_id: 'not-a-uuid', amount: 40000 })).toMatch(/required/);
  });

  it('rejects zero or negative amount', () => {
    expect(validateAllocationInput({ installment_id: VALID_UUID, amount: 0 })).toMatch(/greater than zero/);
  });
});

describe('validateRecordInstallmentPaymentInput', () => {
  const validPayment = {
    amount: 50000,
    payment_method: 'cash',
    payment_date: '2026-09-06',
    allocations: [
      { installment_id: VALID_UUID, amount: 40000 },
      { installment_id: VALID_UUID_2, amount: 10000 },
    ],
  };

  it('accepts a valid payment with allocations', () => {
    expect(validateRecordInstallmentPaymentInput(validPayment)).toBeNull();
  });

  it('rejects when allocation total does not match payment amount', () => {
    const mismatch = {
      ...validPayment,
      allocations: [
        { installment_id: VALID_UUID, amount: 30000 },
        { installment_id: VALID_UUID_2, amount: 10000 },
      ],
    };
    expect(validateRecordInstallmentPaymentInput(mismatch)).toMatch(/must equal/);
  });

  it('rejects duplicate installment_ids in allocations', () => {
    const duplicate = {
      ...validPayment,
      allocations: [
        { installment_id: VALID_UUID, amount: 25000 },
        { installment_id: VALID_UUID, amount: 25000 },
      ],
    };
    expect(validateRecordInstallmentPaymentInput(duplicate)).toMatch(/only once/);
  });

  it('rejects zero or negative payment amount', () => {
    expect(validateRecordInstallmentPaymentInput({ ...validPayment, amount: 0 })).toMatch(/greater than zero/);
  });

  it('rejects invalid payment method', () => {
    expect(validateRecordInstallmentPaymentInput({ ...validPayment, payment_method: 'bitcoin' })).toMatch(/must be one of/);
  });

  it('accepts empty allocations array (unallocated payment)', () => {
    expect(validateRecordInstallmentPaymentInput({ ...validPayment, allocations: [] })).toBeNull();
  });
});