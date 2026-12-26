// ============================================================
// AI Actions — validation + deterministic action detection.
//
// The client and the model are both untrusted inputs. This module
// bounds them:
//
//   - natural-language requests are length-capped,
//   - action language is detected with transparent keywords (no LLM
//     routing call anywhere in Phase 13),
//   - numeric criteria ("below 75%", "more than ₹10,000") are parsed
//     deterministically so the model never supplies matching rules,
//   - plan payloads are built SERVER-SIDE from authoritative data —
//     there is no client- or model-supplied target list to sanitise;
//     approval reads back the persisted server-owned blueprint only.
//
// Every constant here is a real product boundary tested in
// validation.test.ts.
// ============================================================

/**
 * Maximum recipients/targets in one plan (phase 13 MVP). Requests that
 * match MORE students than this are refused with a refine hint — we
 * never silently truncate an audience into mass execution.
 */
export const MAX_TARGETS = 50;

/** Plan time-to-live in hours; expiry is enforced on the SERVER clock. */
export const PLAN_TTL_HOURS = 24;

/** Default follow-up due offset from proposal time. */
export const FOLLOW_UP_DUE_HOURS = 48;

/** Request bound — mirrors copilot's MESSAGE_MAX_LENGTH. */
export const REQUEST_MAX_LENGTH = 2000;

/** Description budget persisted under each proposed follow-up. */
export const FOLLOW_UP_DESCRIPTION_MAX = 1000;

// ------------------------------------------------------------
// Action-language detection (deterministic keyword routing)
// ------------------------------------------------------------

const SEND_TERMS = ['send', 'message ', 'notify', 'whatsapp', 'blast'] as const;
const FOLLOW_UP_TERMS = [
  'follow up',
  'follow-up',
  'followup',
  'create follow',
  'add follow',
  'task for',
  'remind me to',
] as const;

export type ActionIntentType = 'create_follow_up' | 'send_whatsapp_template';

export interface ActionIntent {
  /** true when the question contains explicit operational language */
  actionable: boolean
  /** Which supported action the wording implies; null = informational */
  actionType: ActionIntentType | null
}

/**
 * Detect whether a natural-language request wants an OPERATIONAL
 * mutation (vs. information only) and which supported kind. Pure +
 * fully testable; unsupported phrasings stay informational.
 *
 * Order matters: explicit send words win over soft follow-up words,
 * so "send reminders about overdue follow-ups" drafts a WhatsApp send.
 */
export function detectActionIntent(question: string): ActionIntent {
  const lower = question.toLowerCase();
  if (SEND_TERMS.some((t) => lower.includes(t))) {
    return { actionable: true, actionType: 'send_whatsapp_template' };
  }
  if (FOLLOW_UP_TERMS.some((t) => lower.includes(t))) {
    return { actionable: true, actionType: 'create_follow_up' };
  }
  return { actionable: false, actionType: null };
}

/**
 * Phrases that LOOK like actions but fall outside the Phase 13
 * vocabulary. The assistant explains instead of failing silently.
 */
const UNSUPPORTED_ACTION_TERMS = [
  'delete ', 'remove ', 'refund ', 'edit mark', 'change mark',
  'mark attendance', 'cancel admission',
] as const;

export function detectUnsupportedAction(question: string): string | null {
  const lower = question.toLowerCase();
  if (UNSUPPORTED_ACTION_TERMS.some((t) => lower.includes(t))) {
    return (
      'This action is not supported yet. Klasify can currently draft ' +
      'follow-up tasks or send approved WhatsApp templates after your review.'
    );
  }
  return null;
}

// ------------------------------------------------------------
// Deterministic domain + criteria parsing
// ------------------------------------------------------------

export type ActionDomain = 'fees' | 'attendance';

/**
 * Which student pool does this request describe? Attendance keywords
 * dominate when present (a percentage in the text is unambiguous);
 * money keywords select the fees pool. Neither → null (the caller
 * refuses to guess a pool and stays informational).
 */
export function detectActionDomain(question: string): ActionDomain | null {
  const lower = question.toLowerCase();
  const attendanceHit =
    /\d\s*%/.test(lower) ||
    lower.includes('attendance') ||
    lower.includes('absent') ||
    lower.includes('present');
  const feeHit =
    lower.includes('fee') ||
    lower.includes('outstanding') ||
    lower.includes('payment') ||
    lower.includes('unpaid') ||
    lower.includes('balance') ||
    lower.includes('\u20b9') ||
    lower.includes('rupees');
  // A percentage or attendance word always means the attendance pool;
  // otherwise money words pick fees. When BOTH appear attendance wins —
  // the rarer, more specific intent ("remind low-attendance parents").
  if (attendanceHit) return 'attendance';
  if (feeHit) return 'fees';
  return null;
}

/**
 * Attendance floor stated in the request ("below 75%", "under 80 %").
 * Bounded to a sane whole number 1–99; anything else falls back to the
 * product default chosen at call sites.
 */
export function parseAttendanceThreshold(question: string): number | null {
  const match = question.match(/(\d{1,3})\s*%/);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isInteger(value) || value < 1 || value > 99) return null;
  return value;
}

/**
 * Outstanding-balance floor stated in the request
 * ("more than ₹10,000", "above Rs 5000", "₹15k"). Whole rupees or
 * null when no amount is stated.
 */
export function parseFeeFloor(question: string): number | null {
  const normalised = question.toLowerCase().replace(/,/g, '');
  const rupeeMatch = normalised.match(
    /(?:\u20b9|rs\.?)\s*(\d+(?:\.\d+)?)\s*(k\b)?/,
  );
  if (rupeeMatch) {
    let value = Number(rupeeMatch[1]);
    if (!Number.isFinite(value)) return null;
    if (rupeeMatch[2]) value *= 1000; // "₹15k" → 15000
    return Math.round(value);
  }
  const thousandMatch = normalised.match(/(\d+(?:\.\d+)?)\s*(?:k\b|thousand)/);
  if (thousandMatch) {
    const value = Number(thousandMatch[1]);
    return Number.isFinite(value) ? Math.round(value * 1000) : null;
  }
  return null;
}

// ------------------------------------------------------------
// Expiry (server clock only)
// ------------------------------------------------------------

/** True when `expiresAt` (ISO) has passed relative to `now`. */
export function isPlanExpired(expiresAt: string, now: Date = new Date()): boolean {
  const expires = new Date(expiresAt);
  // Unparseable expiry can never be proven fresh — treat as expired.
  if (Number.isNaN(expires.getTime())) return true;
  return expires.getTime() <= now.getTime();
}

/** ISO timestamp `hours` ahead of `now` — plan TTL + due dates. */
export function isoHoursFromNow(hours: number, now: Date = new Date()): string {
  return new Date(now.getTime() + hours * 3_600_000).toISOString();
}


