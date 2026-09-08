// ============================================================
// Smart follow-ups validation — pure, unit-testable, no I/O.
//
// Validates everything the Phase 10 automation domain accepts:
//
//   - the fixed trigger vocabulary — the Phase 10 MVP rule keys plus
//     Phase 2B's installment_reminder configuration (still a
//     deliberate product boundary, not a workflow engine),
//   - automation-rule PATCH bodies (enabled flag, name, optional
//     low-attendance threshold, optional WhatsApp template id),
//   - follow-up status transitions (only completed/dismissed are
//     valid targets, and only from pending),
//   - queue status filters accepted by GET /api/follow-up-queue.
//
// Every validator returns `null` when the value is valid, otherwise a
// short human-readable error — the same convention as
// src/lib/attendance|fees|communications/validation.ts. UUID checks
// reuse the shared helper in src/lib/deals/validation.
// ============================================================

import { isValidUuid } from '../deals/validation';

// ------------------------------------------------------------
// Trigger vocabulary
// ------------------------------------------------------------

export const RULE_KEYS = [
  'attendance_absent',
  'low_attendance',
  'fee_outstanding',
  'admission_welcome',
  'exam_result',
  'installment_reminder',
] as const;

export type RuleKey = (typeof RULE_KEYS)[number];

/**
 * Reserved trigger_type for follow-ups created by approved AI action
 * plans (Phase 13). Stored in automation_follow_ups.trigger_type so that
 * AI-driven queue items render in the existing queue surface without a
 * parallel follow-up system. Never matches an automation RuleKey.
 */
export const AI_ACTION_TRIGGER_TYPE = 'ai_action' as const;

/** Read-only list, for tests and UI iteration. */
export const RULE_KEYS_LIST: readonly RuleKey[] = RULE_KEYS;

export function isRuleKey(value: unknown): value is RuleKey {
  return (
    typeof value === 'string' &&
    (RULE_KEYS_LIST as readonly string[]).includes(value)
  );
}

/**
 * Rule keys whose configuration includes a numeric threshold. Both
 * share the same whole-number 1..99 value space; the evaluator for
 * each rule decides what the number means (attendance percentage
 * floor / days before an installment's due date).
 */
export const THRESHOLD_RULE_KEYS: readonly RuleKey[] = [
  'low_attendance',
  'installment_reminder',
];

/** True when a rule key accepts a numeric threshold configuration. */
export function usesThreshold(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    (THRESHOLD_RULE_KEYS as readonly string[]).includes(value)
  );
}

// ------------------------------------------------------------
// Field limits — real system constraints, not invented ones.
// ------------------------------------------------------------

/** Default low-attendance percentage floor (product decision). */
export const DEFAULT_LOW_ATTENDANCE_THRESHOLD = 75;

export const THRESHOLD_MIN = 1;
export const THRESHOLD_MAX = 99;

/** Mirrors automation_rules.name_length CHECK (<= 120). */
export const RULE_NAME_MAX = 120;

/**
 * Validate an automation rule ID (route param). Returns `null` when
 * valid, otherwise a short error message.
 */
export function validateRuleId(value: unknown): string | null {
  if (!isValidUuid(value)) return 'automation rule ID is required';
  return null;
}

/**
 * Validate a follow-up ID (route param).
 */
export function validateFollowUpId(value: unknown): string | null {
  if (!isValidUuid(value)) return 'follow-up ID is required';
  return null;
}

/**
 * Validate a low-attendance threshold: whole number between 1 and 99.
 * Numeric strings are accepted (HTML inputs submit strings); anything
 * else — floats, zero, negatives, ≥100 — is rejected with a message.
 */
export function validateThresholdValue(value: unknown): string | null {
  const parsed =
    typeof value === 'string' && value.trim() !== ''
      ? Number(value.trim())
      : value;
  if (
    typeof parsed !== 'number' ||
    !Number.isFinite(parsed) ||
    !Number.isInteger(parsed)
  ) {
    return 'threshold must be a whole number';
  }
  if (parsed < THRESHOLD_MIN || parsed > THRESHOLD_MAX) {
    return `threshold must be between ${THRESHOLD_MIN} and ${THRESHOLD_MAX}`;
  }
  return null;
}

// ------------------------------------------------------------
// Automation rule PATCH bodies
// ------------------------------------------------------------

export interface NormalizedRulePatch {
  enabled?: boolean;
  name?: string;
  /** `undefined` = untouched, `null` = explicitly cleared. */
  threshold?: number | null;
  /** `undefined` = untouched, `null` = detach the template. */
  template_id?: string | null;
}

/**
 * Validate + normalise a PATCH /api/automation-rules/[id] body.
 *
 * Returns `{ error: null, patch }` on success where `patch` carries
 * ONLY the recognised fields the caller actually sent. Unknown extra
 * fields are ignored (forward-compatible), wrong-typed ones are
 * rejected. The caller still enforces per-rule constraints (threshold
 * only applies to low_attendance) because that depends on the rule
 * row, which needs the database.
 */
export function normalizeRulePatch(body: unknown): {
  error: string | null;
  patch: NormalizedRulePatch;
} {
  const empty: NormalizedRulePatch = {};
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'request body must be a JSON object', patch: empty };
  }
  const record = body as Record<string, unknown>;
  const patch: NormalizedRulePatch = {};

  if (record['enabled'] !== undefined) {
    if (typeof record['enabled'] !== 'boolean') {
      return { error: 'enabled must be a boolean', patch: empty };
    }
    patch.enabled = record['enabled'];
  }

  if (record['name'] !== undefined) {
    if (typeof record['name'] !== 'string') {
      return { error: 'name must be a string', patch: empty };
    }
    const trimmed = record['name'].trim();
    if (trimmed === '') {
      return { error: 'name cannot be empty', patch: empty };
    }
    if (trimmed.length > RULE_NAME_MAX) {
      return {
        error: `name must be at most ${RULE_NAME_MAX} characters`,
        patch: empty,
      };
    }
    patch.name = trimmed;
  }

  if (record['threshold'] !== undefined) {
    if (record['threshold'] === null) {
      patch.threshold = null;
    } else {
      const thresholdError = validateThresholdValue(record['threshold']);
      if (thresholdError) return { error: thresholdError, patch: empty };
      patch.threshold = Number(
        typeof record['threshold'] === 'string'
          ? record['threshold'].trim()
          : record['threshold'],
      );
    }
  }

  if (record['template_id'] !== undefined) {
    if (record['template_id'] === null) {
      patch.template_id = null;
    } else if (typeof record['template_id'] !== 'string') {
      return { error: 'template_id must be a UUID or null', patch: empty };
    } else if (!isValidUuid(record['template_id'])) {
      return { error: 'template_id must be a valid UUID', patch: empty };
    } else {
      patch.template_id = record['template_id'];
    }
  }

  return { error: null, patch };
}

// ------------------------------------------------------------
// Follow-up statuses
// ------------------------------------------------------------

/** Queue lifecycle values stored in automation_follow_ups.status. */
export const FOLLOW_UP_STATUSES = [
  'pending',
  'completed',
  'dismissed',
] as const;

export type FollowUpStatus = (typeof FOLLOW_UP_STATUSES)[number];

/**
 * Statuses a staff member can transition a PENDING follow-up to.
 * completed/dismissed are terminal — the API rejects further changes.
 */
export const FOLLOW_UP_ACTION_STATUSES = ['completed', 'dismissed'] as const;

export type FollowUpActionStatus = (typeof FOLLOW_UP_ACTION_STATUSES)[number];

export function isFollowUpActionStatus(
  value: unknown,
): value is FollowUpActionStatus {
  return (
    typeof value === 'string' &&
    (FOLLOW_UP_ACTION_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Validate the body of PATCH /api/follow-up-queue/[id]. Only
 * completed | dismissed are accepted — creation and reopening are not
 * API operations in the MVP.
 */
export function validateFollowUpStatusInput(value: unknown): string | null {
  if (!isFollowUpActionStatus(value)) {
    return "status must be either 'completed' or 'dismissed'";
  }
  return null;
}

// ------------------------------------------------------------
// Queue filters
// ------------------------------------------------------------

export const QUEUE_STATUS_FILTERS = [...FOLLOW_UP_STATUSES, 'all'] as const;

export type QueueStatusFilter = (typeof QUEUE_STATUS_FILTERS)[number];

/**
 * Validate the ?status= filter on GET /api/follow-up-queue. Anything
 * unknown is rejected rather than silently widened.
 */
export function validateQueueStatusFilter(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    !(QUEUE_STATUS_FILTERS as readonly string[]).includes(value)
  ) {
    return `status must be one of: ${(QUEUE_STATUS_FILTERS as readonly string[]).join(', ')}`;
  }
  return null;
}

