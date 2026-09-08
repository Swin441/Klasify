// ============================================================
// Installment reminder — WhatsApp template parameter resolver
// (Phase 2B Step 4).
//
// The ONLY supported consumer is the `installment_reminder`
// automation rule. It maps a trusted, server-side installment
// context onto the POSITIONAL {{1}}, {{2}} … placeholders that the
// approved WhatsApp template's `body_text` declares.
//
// WHY A CANONICAL ORDER (not a name->value map):
//   Meta's template variables are purely positional — `body_text`
//   carries `{{1}}`, `{{2}}` and nothing else. There is no named
//   variable mapping stored on the row. So the resolver fixes a
//   single canonical ordering; `{{N}}` always resolves to the Nth
//   entry below. Template authors create the body in that order.
//   This makes the mapping deterministic and independent of
//   JavaScript object-property iteration order.
//
// SAFETY:
//   - every value is derived from trusted server context — never
//     from a request body or client input
//   - unsupported positions ({{N}} beyond the supported set) throw
//   - missing required values throw (never emit "undefined"/"null")
//   - money is presentation-only; accounting numerics are untouched
//   - dates are parsed as YYYY-MM-DD components only — no TZ shift
// ============================================================

import { extractVariableIndices } from '@/lib/whatsapp/template-validators';
import type { InstallmentReminderState } from './installment-reminder';

// ------------------------------------------------------------
// Canonical variable order — the template contract.
//
// {{1}} -> entry[0], {{2}} -> entry[1], ...
// ------------------------------------------------------------
const INSTALLMENT_REMINDER_VARIABLES = [
  'student_name',       // {{1}}
  'installment_number', // {{2}}
  'installment_amount', // {{3}}
  'amount_paid',        // {{4}}
  'amount_remaining',   // {{5}}
  'due_date',           // {{6}}
  'days_until_due',     // {{7}}
  'days_overdue',       // {{8}}
  'reminder_state',     // {{9}}
] as const;

export type InstallmentReminderVariable =
  (typeof INSTALLMENT_REMINDER_VARIABLES)[number];

/** Trusted server-side context the resolver draws values from. */
export interface InstallmentReminderContext {
  /** Student display name (account-scoped contact). Required. */
  student_name: string | null;
  /** 1-based installment number. */
  installment_number: number;
  /** Full installment amount (numeric, presentation-formatted). */
  installment_amount: number;
  /** Amount paid against this installment (numeric). */
  amount_paid: number;
  /** Remaining balance on this installment (numeric). */
  amount_remaining: number;
  /** Due date as YYYY-MM-DD. */
  due_date: string;
  /** Calendar days until due (negative = overdue). */
  days_until_due: number;
  /** max(0, -days_until_due). */
  days_overdue: number;
  /** 'due_soon' | 'due_today' | 'overdue' — null when not eligible. */
  reminder_state: InstallmentReminderState | null;
}

export class InstallmentTemplateParamsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InstallmentTemplateParamsError';
  }
}

// ------------------------------------------------------------
// Formatting helpers — presentation-only, deterministic.
// ------------------------------------------------------------

const MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

/**
 * Format a whole-number amount with Indian-style grouping.
 * Deterministic — fixed `en-IN` locale, no runtime locale dependence.
 * 5000 -> "5,000", 500000 -> "5,00,000".
 */
function formatMoney(value: number): string {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new InstallmentTemplateParamsError(
      `Invalid money value: ${String(value)}`,
    );
  }
  // Accounting values render as whole numbers for WhatsApp display.
  const rounded = Math.round(n);
  return new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(rounded);
}

/**
 * Format a YYYY-MM-DD due date as a readable, locale-safe string.
 * Parses components directly — no `new Date(YYYY-MM-DD)` (which would
 * be interpreted as UTC and could shift a date near midnight in some
 * timezones). Output: "10 Sep 2026".
 */
function formatDueDate(dueDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueDate);
  if (!match) {
    throw new InstallmentTemplateParamsError(
      `Invalid due_date (expected YYYY-MM-DD): ${dueDate}`,
    );
  }
  const monthIndex = parseInt(match[2], 10) - 1;
  if (monthIndex < 0 || monthIndex > 11) {
    throw new InstallmentTemplateParamsError(
      `Invalid due_date month: ${dueDate}`,
    );
  }
  return `${parseInt(match[3], 10)} ${MONTHS_SHORT[monthIndex]} ${match[1]}`;
}

/** Human-friendly reminder state for WhatsApp display. */
function formatReminderState(state: InstallmentReminderState | null): string {
  switch (state) {
    case 'due_soon':
      return 'due soon';
    case 'due_today':
      return 'due today';
    case 'overdue':
      return 'overdue';
    case null:
    case undefined:
      // Defensive: eligible installments always carry a state, but we
      // never silently inject "null" into a message.
      throw new InstallmentTemplateParamsError(
        'reminder_state is required but was null.',
      );
    default:
      throw new InstallmentTemplateParamsError(
        `Unknown reminder_state: ${String(state)}`,
      );
  }
}

// ------------------------------------------------------------
// Per-variable resolution.
// ------------------------------------------------------------

function resolveVariableValue(
  name: InstallmentReminderVariable,
  context: InstallmentReminderContext,
): string {
  switch (name) {
    case 'student_name': {
      if (!context.student_name || !context.student_name.trim()) {
        throw new InstallmentTemplateParamsError(
          'student_name is required but the student has no name on file.',
        );
      }
      return context.student_name.trim();
    }
    case 'installment_number':
      return String(context.installment_number);
    case 'installment_amount':
      return formatMoney(context.installment_amount);
    case 'amount_paid':
      return formatMoney(context.amount_paid);
    case 'amount_remaining':
      return formatMoney(context.amount_remaining);
    case 'due_date':
      return formatDueDate(context.due_date);
    case 'days_until_due':
      return String(context.days_until_due);
    case 'days_overdue':
      return String(context.days_overdue);
    case 'reminder_state':
      return formatReminderState(context.reminder_state);
    default: {
      // Exhaustiveness guard — should never trigger because the index
      // check below already rejects out-of-range positions.
      const _exhaustive: never = name;
      throw new InstallmentTemplateParamsError(
        `Unsupported variable: ${String(_exhaustive)}`,
      );
    }
  }
}

// ------------------------------------------------------------
// Public resolver.
// ------------------------------------------------------------

/**
 * Resolve the positional parameters for an installment reminder
 * template send.
 *
 * @param context  Trusted server-side installment context (from the
 *                 cron's evaluation, plus a server-resolved student name).
 * @param templateBodyText  The approved template's `body_text` with
 *                          {{1}}, {{2}} ... placeholders.
 * @returns Ordered `string[]` — index 0 fills {{1}}, index 1 fills
 *          {{2}}, etc. Empty array when the template has no variables
 *          (preserves existing no-variable behavior).
 * @throws InstallmentTemplateParamsError on unsupported variables or
 *         missing required values — callers treat this as a send
 *         failure and preserve the follow-up.
 */
export function resolveInstallmentReminderTemplateParams(
  context: InstallmentReminderContext,
  templateBodyText: string,
): string[] {
  // Positional indices the template actually uses, sorted ascending.
  // e.g. "Hi {{1}} {{2}}" -> [1, 2].
  const indices = extractVariableIndices(templateBodyText);

  // No-variable template -> empty params -> existing behavior.
  if (indices.length === 0) return [];

  const maxSupported = INSTALLMENT_REMINDER_VARIABLES.length;

  // Reject any {{N}} beyond what we support — never silently drop.
  for (const idx of indices) {
    if (idx > maxSupported) {
      throw new InstallmentTemplateParamsError(
        `Template variable {{${idx}}} is not supported. This resolver supports {{1}}-{{${maxSupported}}}.`,
      );
    }
  }

  // Resolve in positional order. `indices` is already sorted, and each
  // position maps to a fixed entry in the canonical list — no object
  // iteration is involved, so output order is deterministic.
  return indices.map((idx) => {
    const varName = INSTALLMENT_REMINDER_VARIABLES[idx - 1];
    return resolveVariableValue(varName, context);
  });
}
