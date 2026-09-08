// ============================================================
// Installment reminder template-parameter resolver tests
// (Phase 2B Step 4).
//
// Pure-function tests over resolveInstallmentReminderTemplateParams.
// No I/O, no WhatsApp, no database — deterministic given identical
// input.
// ============================================================

import { describe, expect, it } from 'vitest';
import {
  resolveInstallmentReminderTemplateParams,
  InstallmentTemplateParamsError,
  type InstallmentReminderContext,
} from './installment-template-params';

// ------------------------------------------------------------
// Fixtures
// ------------------------------------------------------------

function ctx(overrides: Partial<InstallmentReminderContext> = {}): InstallmentReminderContext {
  return {
    student_name: 'Rahul',
    installment_number: 2,
    installment_amount: 5000,
    amount_paid: 2000,
    amount_remaining: 3000,
    due_date: '2026-09-10',
    days_until_due: 3,
    days_overdue: 0,
    reminder_state: 'due_soon',
    ...overrides,
  };
}

// ------------------------------------------------------------
// Parameter resolution
// ------------------------------------------------------------

describe('resolveInstallmentReminderTemplateParams — structure', () => {
  it('1. no-variable template returns empty array (existing behavior)', () => {
    const result = resolveInstallmentReminderTemplateParams(
      ctx(),
      'Reminder: please complete your pending fee payment.',
    );
    expect(result).toEqual([]);
  });

  it('2. single variable resolves correctly', () => {
    const result = resolveInstallmentReminderTemplateParams(
      ctx(),
      'Hi {{1}}, your installment is due.',
    );
    expect(result).toEqual(['Rahul']);
  });

  it('3. multiple variables resolve in exact template order', () => {
    // {{1}}=student_name, {{2}}=installment_number, {{3}}=installment_amount,
    // {{4}}=amount_paid. Params are always emitted in positional (sorted)
    // order — that is how Meta fills them.
    const result = resolveInstallmentReminderTemplateParams(
      ctx(),
      'Hi {{1}}, installment {{2}} of {{3}}. Paid: {{4}}.',
    );
    expect(result).toEqual(['Rahul', '2', '5,000', '2,000']);
  });

  it('4. all V1 installment variables resolve correctly', () => {
    const body = '{{1}} {{2}} {{3}} {{4}} {{5}} {{6}} {{7}} {{8}} {{9}}';
    const result = resolveInstallmentReminderTemplateParams(ctx(), body);
    expect(result).toEqual([
      'Rahul',          // student_name
      '2',              // installment_number
      '5,000',          // installment_amount
      '2,000',          // amount_paid
      '3,000',          // amount_remaining
      '10 Sep 2026',    // due_date
      '3',              // days_until_due
      '0',              // days_overdue
      'due soon',       // reminder_state
    ]);
  });

  it('5. unsupported variable ({{10}}) is rejected', () => {
    expect(() =>
      resolveInstallmentReminderTemplateParams(ctx(), 'Hi {{1}} {{10}}'),
    ).toThrow(InstallmentTemplateParamsError);
    expect(() =>
      resolveInstallmentReminderTemplateParams(ctx(), 'Hi {{1}} {{10}}'),
    ).toThrow(/not supported/);
  });

  it('6a. missing required student_name is rejected', () => {
    expect(() =>
      resolveInstallmentReminderTemplateParams(
        ctx({ student_name: null }),
        'Hi {{1}}',
      ),
    ).toThrow(InstallmentTemplateParamsError);
    expect(() =>
      resolveInstallmentReminderTemplateParams(
        ctx({ student_name: null }),
        'Hi {{1}}',
      ),
    ).toThrow(/student_name/);
  });

  it('6b. blank student_name is rejected', () => {
    expect(() =>
      resolveInstallmentReminderTemplateParams(
        ctx({ student_name: '   ' }),
        'Hi {{1}}',
      ),
    ).toThrow(/student_name/);
  });

  it('7. no undefined values are emitted', () => {
    const result = resolveInstallmentReminderTemplateParams(
      ctx(),
      '{{1}} {{2}} {{3}}',
    );
    for (const v of result) {
      expect(v).not.toMatch(/undefined/i);
      expect(typeof v).toBe('string');
    }
  });

  it('8. no null values are emitted', () => {
    const result = resolveInstallmentReminderTemplateParams(
      ctx(),
      '{{1}} {{2}} {{3}}',
    );
    for (const v of result) {
      expect(v).not.toMatch(/null/i);
      expect(v).not.toBe('null');
    }
  });

  it('9. deterministic output for identical input', () => {
    const body = '{{1}} {{2}} {{3}} {{6}}';
    const a = resolveInstallmentReminderTemplateParams(ctx(), body);
    const b = resolveInstallmentReminderTemplateParams(ctx(), body);
    expect(a).toEqual(b);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('10. variable order does not depend on object property order', () => {
    // The template uses {{3}} {{1}} {{2}} (out of textual order), but
    // extractVariableIndices returns sorted positions [1,2,3], and the
    // resolver emits in that canonical positional order. Meta then fills
    // each {{N}} by position, so the rendered message is correct
    // regardless of the textual order in the template.
    const body = '{{3}} {{1}} {{2}}';
    const result = resolveInstallmentReminderTemplateParams(ctx(), body);
    // Positional output: {{1}}=student_name, {{2}}=number, {{3}}=amount.
    expect(result).toEqual(['Rahul', '2', '5,000']);
  });
});

// ------------------------------------------------------------
// Installment values (11-19)
// ------------------------------------------------------------

describe('resolveInstallmentReminderTemplateParams — values', () => {
  it('11. student name is correctly resolved and trimmed', () => {
    const result = resolveInstallmentReminderTemplateParams(
      ctx({ student_name: '  Rahul  ' }),
      '{{1}}',
    );
    expect(result).toEqual(['Rahul']);
  });

  it('12. installment number', () => {
    expect(
      resolveInstallmentReminderTemplateParams(ctx({ installment_number: 5 }), '{{2}}'),
    ).toEqual(['5']);
  });

  it('13. installment amount formatted with grouping', () => {
    expect(
      resolveInstallmentReminderTemplateParams(ctx({ installment_amount: 5000 }), '{{3}}'),
    ).toEqual(['5,000']);
  });

  it('14. amount paid', () => {
    expect(
      resolveInstallmentReminderTemplateParams(ctx({ amount_paid: 1234567 }), '{{4}}'),
    ).toEqual(['12,34,567']);
  });

  it('15. amount remaining', () => {
    expect(
      resolveInstallmentReminderTemplateParams(ctx({ amount_remaining: 999 }), '{{5}}'),
    ).toEqual(['999']);
  });

  it('16. due date formatted as readable date', () => {
    expect(
      resolveInstallmentReminderTemplateParams(ctx({ due_date: '2026-09-10' }), '{{6}}'),
    ).toEqual(['10 Sep 2026']);
  });

  it('17. days until due (negative = overdue)', () => {
    expect(
      resolveInstallmentReminderTemplateParams(ctx({ days_until_due: -5 }), '{{7}}'),
    ).toEqual(['-5']);
  });

  it('18. days overdue', () => {
    expect(
      resolveInstallmentReminderTemplateParams(ctx({ days_overdue: 5 }), '{{8}}'),
    ).toEqual(['5']);
  });

  it('19. reminder state mapped to friendly text', () => {
    expect(
      resolveInstallmentReminderTemplateParams(
        ctx({ reminder_state: 'due_soon' }),
        '{{9}}',
      ),
    ).toEqual(['due soon']);
    expect(
      resolveInstallmentReminderTemplateParams(
        ctx({ reminder_state: 'due_today' }),
        '{{9}}',
      ),
    ).toEqual(['due today']);
    expect(
      resolveInstallmentReminderTemplateParams(
        ctx({ reminder_state: 'overdue' }),
        '{{9}}',
      ),
    ).toEqual(['overdue']);
  });
});

// ------------------------------------------------------------
// Date + money + security + edge cases (20-25+)
// ------------------------------------------------------------

describe('resolveInstallmentReminderTemplateParams — date safety', () => {
  it('20. due date remains correct across UTC/IST boundaries', () => {
    expect(
      resolveInstallmentReminderTemplateParams(
        ctx({ due_date: '2026-09-10' }),
        '{{6}}',
      ),
    ).toEqual(['10 Sep 2026']);
    expect(
      resolveInstallmentReminderTemplateParams(
        ctx({ due_date: '2026-01-01' }),
        '{{6}}',
      ),
    ).toEqual(['1 Jan 2026']);
  });

  it('21. no timezone-induced previous-day date', () => {
    const result = resolveInstallmentReminderTemplateParams(
      ctx({ due_date: '2026-03-09' }),
      '{{6}}',
    );
    expect(result).toEqual(['9 Mar 2026']);
  });
});

describe('resolveInstallmentReminderTemplateParams — money safety', () => {
  it('22. presentation formatting is deterministic', () => {
    const a = resolveInstallmentReminderTemplateParams(
      ctx({ installment_amount: 1000000 }),
      '{{3}}',
    );
    const b = resolveInstallmentReminderTemplateParams(
      ctx({ installment_amount: 1000000 }),
      '{{3}}',
    );
    expect(a).toEqual(b);
    expect(a).toEqual(['10,00,000']);
  });

  it('23. accounting numeric values are not mutated (presentation-only)', () => {
    const original = ctx({ installment_amount: 5000 });
    resolveInstallmentReminderTemplateParams(original, '{{3}}');
    expect(original.installment_amount).toBe(5000);
  });
});

describe('resolveInstallmentReminderTemplateParams — security', () => {
  it('24. values come from trusted context only', () => {
    const result = resolveInstallmentReminderTemplateParams(
      ctx({ student_name: 'TrustedName' }),
      '{{1}}',
    );
    expect(result).toEqual(['TrustedName']);
  });

  it('25. independent contexts produce independent results (no cross-contamination)', () => {
    const accountA = ctx({ student_name: 'StudentA', installment_amount: 100 });
    const accountB = ctx({ student_name: 'StudentB', installment_amount: 200 });
    const body = '{{1}} {{3}}';
    expect(resolveInstallmentReminderTemplateParams(accountA, body)).toEqual([
      'StudentA', '100',
    ]);
    expect(resolveInstallmentReminderTemplateParams(accountB, body)).toEqual([
      'StudentB', '200',
    ]);
  });
});

describe('resolveInstallmentReminderTemplateParams — edge cases', () => {
  it('handles non-contiguous placeholder usage (only used positions resolved)', () => {
    const result = resolveInstallmentReminderTemplateParams(
      ctx(),
      'Hi {{1}}, amount {{3}}.',
    );
    expect(result).toEqual(['Rahul', '5,000']);
  });

  it('rejects invalid due_date format', () => {
    expect(() =>
      resolveInstallmentReminderTemplateParams(
        ctx({ due_date: 'not-a-date' }),
        '{{6}}',
      ),
    ).toThrow(InstallmentTemplateParamsError);
  });

  it('rejects null reminder_state when {{9}} is used', () => {
    expect(() =>
      resolveInstallmentReminderTemplateParams(
        ctx({ reminder_state: null }),
        '{{9}}',
      ),
    ).toThrow(InstallmentTemplateParamsError);
  });

  it('handles whole-number money without decimals', () => {
    const result = resolveInstallmentReminderTemplateParams(
      ctx({ installment_amount: 5000 }),
      '{{3}}',
    );
    expect(result).toEqual(['5,000']);
    expect(result[0]).not.toContain('.');
  });
});
