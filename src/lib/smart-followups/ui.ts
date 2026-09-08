// ============================================================
// Smart follow-ups UI helpers — pure, unit-testable, no I/O.
//
// Client-side display helpers for the Phase 10 surfaces:
//   - src/app/(dashboard)/follow-up-queue   (staff queue)
//   - src/app/(dashboard)/automation-settings
//   - the compact Student 360 follow-up section
//
// Same convention as src/lib/exams/ui.ts and src/lib/students/ui.ts:
// functions are total, never throw on bad input, and only shape data
// the automation APIs already scoped to the authenticated account.
// ============================================================

import { AI_ACTION_TRIGGER_TYPE, type FollowUpStatus, type RuleKey } from './validation';

// ------------------------------------------------------------
// Trigger labels
// ------------------------------------------------------------

const TRIGGER_LABELS: Record<RuleKey, string> = {
  attendance_absent: 'Absence follow-up',
  low_attendance: 'Low attendance alert',
  fee_outstanding: 'Fee outstanding reminder',
  admission_welcome: 'New admission welcome',
  exam_result: 'Exam result notification',
  installment_reminder: 'Installment payment reminder',
};

/** Human label for a trigger type; unknown values fall back safely. */
export function triggerLabel(ruleKey: unknown): string {
  // Phase 13: approved AI action plans land in the same queue with
  // their own reserved trigger_type (not an automation rule).
  if (ruleKey === AI_ACTION_TRIGGER_TYPE) {
    return 'AI action plan';
  }
  if (
    typeof ruleKey === 'string' &&
    ruleKey in TRIGGER_LABELS
  ) {
    return TRIGGER_LABELS[ruleKey as RuleKey];
  }
  return 'Automation';
}

/** One-line "when" sentence shown under each settings card. */
const TRIGGER_DESCRIPTIONS: Record<RuleKey, string> = {
  attendance_absent: 'When a student is marked absent',
  low_attendance: 'When a student\u2019s attendance falls below the threshold',
  fee_outstanding: 'When a student has outstanding fees after a payment change',
  admission_welcome: 'When a new student is admitted',
  exam_result: 'When exam results are saved',
  installment_reminder: 'When an installment payment is due soon or overdue',
};

export function describeTrigger(ruleKey: unknown): string {
  if (typeof ruleKey === 'string' && ruleKey in TRIGGER_DESCRIPTIONS) {
    return TRIGGER_DESCRIPTIONS[ruleKey as RuleKey];
  }
  return 'When an automation event happens';
}

// ------------------------------------------------------------
// Follow-up status presentation
// ------------------------------------------------------------

const STATUS_LABELS: Record<FollowUpStatus, string> = {
  pending: 'Pending',
  completed: 'Completed',
  dismissed: 'Dismissed',
};

/** Capitalised label; unknown values render as-is. */
export function followUpStatusLabel(status: unknown): string {
  if (typeof status === 'string' && status in STATUS_LABELS) {
    return STATUS_LABELS[status as FollowUpStatus];
  }
  return typeof status === 'string' ? status : 'Unknown';
}

/** Badge styling per queue status; unknown values get the neutral style. */
export function followUpStatusBadgeClass(status: unknown): string {
  if (status === 'pending') {
    return 'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-400';
  }
  if (status === 'completed') {
    return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400';
  }
  if (status === 'dismissed') {
    return 'border-border bg-muted text-muted-foreground';
  }
  return 'border-border bg-muted text-muted-foreground';
}

/**
 * Outcome line for the optional WhatsApp send: NULL means the rule had
 * no template configured (nothing was attempted).
 */
export function messageStatusLabel(messageStatus: unknown): string {
  if (messageStatus === 'sent') return 'WhatsApp sent';
  if (messageStatus === 'failed') return 'WhatsApp failed';
  return '\u2014';
}

export function messageBadgeClass(messageStatus: unknown): string {
  if (messageStatus === 'sent') {
    return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400';
  }
  if (messageStatus === 'failed') {
    return 'border-red-500/40 bg-red-500/15 text-red-600 dark:text-red-400';
  }
  return 'border-border bg-muted text-muted-foreground';
}

// ------------------------------------------------------------
// Sorting + counting
// ------------------------------------------------------------

export interface SortableFollowUpLike {
  id: string;
  createdAt: string;
}

/**
 * Newest-created first; ties broken by id so React keys stay stable.
 * Input never mutated — mirrors sortExamHistoryDesc / sortPaymentsDesc.
 */
export function sortFollowUpsDesc<T extends SortableFollowUpLike>(
  rows: readonly T[],
): T[] {
  return [...rows].sort((a, b) => {
    if (a.createdAt !== b.createdAt) {
      return a.createdAt < b.createdAt ? 1 : -1;
    }
    return a.id.localeCompare(b.id);
  });
}

/** Count rows whose status is exactly 'pending'. */
export function pendingCountOf(rows: readonly { status: unknown }[]): number {
  let count = 0;
  for (const row of rows) {
    if (row.status === 'pending') count += 1;
  }
  return count;
}

// ------------------------------------------------------------
// Timestamps
// ------------------------------------------------------------

/**
 * Queue timestamps rendered in the institute's operating timezone,
 * matching the legacy follow-ups page convention (en-IN, Asia/Kolkata).
 * Invalid/missing values degrade to '\u2014' instead of 'Invalid Date'.
 */
export function formatQueueTimestamp(iso: string | null | undefined): string {
  if (!iso) return '\u2014';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '\u2014';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}
