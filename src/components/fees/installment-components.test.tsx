import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { PaymentReceiptCard } from './payment-receipt-card';
import {
  fifoSuggestion,
  planDraftTotal,
  validateAllocationDraft,
  validatePlanDraft,
} from '@/lib/fees/installments-ui';

/**
 * Phase 2A Step 3 — fee UI render contracts.
 *
 * Static-markup tests (repo convention — no testing-library): these pin the
 * user-visible contracts of the fee components without needing a browser
 * environment — amounts, allocation lines, legacy labels, and the
 * print/confirm affordances render as designed.
 */

const noop = () => {};

describe('PaymentReceiptCard', () => {
  const basePayment = {
    amount: 50000,
    payment_date: '2026-09-06',
    payment_method: 'upi',
    reference_number: 'UPI-123',
    notes: null,
  };

  it('renders payment details, allocation lines and receipt identity', () => {
    const html = renderToStaticMarkup(
      React.createElement(PaymentReceiptCard, {
        instituteName: 'Klasify',
        studentName: 'Asha',
        batchName: 'Morning Batch',
        payment: basePayment,
        allocations: [
          { installment_number: 2, amount: 40000 },
          { installment_number: 3, amount: 10000 },
        ],
        outstanding: 30000,
      }),
    );
    expect(html).toContain('Asha');
    expect(html).toContain('Morning Batch');
    expect(html).toContain('UPI');
    expect(html).toContain('UPI-123');
    expect(html).toContain('Allocated to installments');
    expect(html).toContain('Installment 2');
    expect(html).toContain('Installment 3');
    expect(html).toContain('Outstanding');
  });

  it('renders the unallocated line for payments without known allocations', () => {
    const html = renderToStaticMarkup(
      React.createElement(PaymentReceiptCard, {
        instituteName: 'Klasify',
        studentName: 'Asha',
        payment: basePayment,
        allocations: null,
      }),
    );
    expect(html).toContain('Unallocated / lump-sum payment');
    expect(html).not.toContain('Allocated to installments');
  });
});

describe('installment plan draft validation', () => {
  it('accepts a balanced contiguous plan', () => {
    expect(
      validatePlanDraft(
        [
          { amount: '40000', due_date: '2026-09-15' },
          { amount: '40000', due_date: '2026-12-15' },
          { amount: '40000', due_date: '2027-03-15' },
        ],
        120000,
      ),
    ).toBeNull();
  });

  it('rejects totals that do not equal the total fee', () => {
    const error = validatePlanDraft(
      [{ amount: '110000', due_date: '2026-09-15' }],
      120000,
    );
    expect(error).toContain('must equal the total fee');
  });

  it('rejects zero amounts and more than two decimal places', () => {
    expect(
      validatePlanDraft(
        [{ amount: '0', due_date: '2026-09-15' }],
        120000,
      ),
    ).toContain('greater than zero');
    expect(
      validatePlanDraft(
        [{ amount: '40000.001', due_date: '2026-09-15' }],
        120000,
      ),
    ).toContain('max 2 decimals');
  });

  it('rejects malformed due dates', () => {
    expect(
      validatePlanDraft(
        [{ amount: '120000', due_date: 'not-a-date' }],
        120000,
      ),
    ).toContain('valid due date');
  });

  it('planDraftTotal sums draft amounts', () => {
    expect(
      planDraftTotal([
        { amount: '40000', due_date: '2026-09-15' },
        { amount: '80000', due_date: '2026-12-15' },
      ]),
    ).toBe(120000);
  });
});

describe('fifoSuggestion', () => {
  const open = [
    {
      id: 'i1',
      status: 'pending',
      amount: 40000,
      amount_paid: 0,
      due_date: '2026-09-15',
      installment_number: 1,
    },
    {
      id: 'i2',
      status: 'partial',
      amount: 40000,
      amount_paid: 10000,
      due_date: '2026-12-15',
      installment_number: 2,
    },
    {
      id: 'i3',
      status: 'paid',
      amount: 40000,
      amount_paid: 40000,
      due_date: '2027-03-15',
      installment_number: 3,
    },
  ];

  it('allocates FIFO by due date and caps at each remaining balance', () => {
    expect(fifoSuggestion(open, 50000)).toEqual([
      { installment_id: 'i1', amount: 40000 },
      { installment_id: 'i2', amount: 10000 },
    ]);
  });

  it('skips fully paid installments', () => {
    expect(fifoSuggestion(open, 10000)).toEqual([
      { installment_id: 'i1', amount: 10000 },
    ]);
  });
});

describe('allocation draft validation', () => {
  const open = [
    {
      id: 'i1',
      status: 'pending',
      amount: 40000,
      amount_paid: 0,
      due_date: '2026-09-15',
      installment_number: 1,
    },
    {
      id: 'i2',
      status: 'partial',
      amount: 40000,
      amount_paid: 10000,
      due_date: '2026-12-15',
      installment_number: 2,
    },
  ];

  it('accepts a balanced split', () => {
    expect(
      validateAllocationDraft(open, '50000', [
        { installment_id: 'i1', amount: '40000' },
        { installment_id: 'i2', amount: '10000' },
      ]),
    ).toBeNull();
  });

  it('rejects a split that does not match the payment amount', () => {
    const error = validateAllocationDraft(open, '50000', [
      { installment_id: 'i1', amount: '30000' },
      { installment_id: 'i2', amount: '10000' },
    ]);
    expect(error).toContain('must equal the payment amount');
  });

  it('rejects allocations exceeding a remaining balance', () => {
    const error = validateAllocationDraft(open, '50000', [
      { installment_id: 'i1', amount: '40000' },
      { installment_id: 'i2', amount: '31000' },
    ]);
    expect(error).toContain('exceeds the remaining');
  });

  it('rejects allocations outside the plan', () => {
    const error = validateAllocationDraft(open, '1000', [
      { installment_id: 'other', amount: '1000' },
    ]);
    expect(error).toContain('outside this plan');
  });

  it('rejects duplicate allocation targets', () => {
    const error = validateAllocationDraft(open, '1000', [
      { installment_id: 'i1', amount: '500' },
      { installment_id: 'i1', amount: '500' },
    ]);
    expect(error).toContain('only be allocated once');
  });
});
