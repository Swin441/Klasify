// ============================================================
// Exam UI helpers - pure, unit-testable, no I/O.
//
// Client-side display helpers for the Phase 7 exam operations UI
// (src/app/(dashboard)/exams + src/components/exams). Same
// convention as src/lib/fees/ui.ts: functions are total, never
// throw on bad input, and only shape data the exams API already
// scoped to the authenticated account.
// ============================================================

import type { ExamStatusValue } from './validation'

/**
 * Format one score line ("200/250"). Trims trailing .00 so NUMERIC
 * values read naturally; returns '—' for anything missing so table
 * cells stay honest without null checks at every call site.
 */
export function formatScore(
  obtained: number | null | undefined,
  maximum: number | null | undefined,
): string {
  if (obtained == null || maximum == null) return '—'
  return `${formatMarkValue(obtained)}/${formatMarkValue(maximum)}`
}

/** Render a mark value without trailing zeros (78, 78.5 - not 78.00). */
export function formatMarkValue(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100)
}

/** Badge styling per exam status; unknown values get the neutral style. */
export function examStatusBadgeClass(status: unknown): string {
  if (status === 'completed') {
    return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400';
  }
  if (status === 'cancelled') {
    return 'border-red-500/40 bg-red-500/15 text-red-600 dark:text-red-400';
  }
  if (status === 'scheduled') {
    return 'border-sky-500/40 bg-sky-500/15 text-sky-600 dark:text-sky-400';
  }
  return 'border-border bg-muted text-muted-foreground';
}

const STATUS_LABELS: Record<ExamStatusValue, string> = {
  scheduled: 'Scheduled',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

/** Human label for an exam status; unknown values fall back safely. */
export function examStatusLabel(status: unknown): string {
  return STATUS_LABELS[status as ExamStatusValue] ?? 'Scheduled';
}