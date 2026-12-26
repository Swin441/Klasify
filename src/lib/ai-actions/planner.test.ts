// ============================================================
// AI Actions — planner + validation tests (Phase 13).
//
// Pure, I/O-free. Covers:
//   - intent detection
//   - unsupported-action rejection
//   - domain detection (attendance / fees / ambiguous)
//   - attendance / fee threshold parsing
//   - request length bounds
//   - expiry semantics
//   - planner cap, dedupe, and the "exceeded" guard
// ============================================================

import { describe, expect, it } from 'vitest';

import {
  MAX_TARGETS,
  PLAN_TTL_HOURS,
  REQUEST_MAX_LENGTH,
  detectActionDomain,
  detectActionIntent,
  detectUnsupportedAction,
  isPlanExpired,
  isoHoursFromNow,
  parseAttendanceThreshold,
  parseFeeFloor,
} from './validation';
import {
  buildPlanActions,
  selectTargets,
  type CandidateStudent,
  type PlannerPools,
} from './planner';

function candidate(id: string, metric = 'm'): CandidateStudent {
  return { admissionId: id, studentName: id, batchName: 'Batch A', metric };
}

function emptyPools(domain: 'attendance' | 'fees' | null = null): PlannerPools {
  return {
    domain,
    attendanceCandidates: [],
    feeCandidates: [],
  };
}

describe('detectActionIntent', () => {
  it('detects WhatsApp send phrases', () => {
    const cases = [
      'Send a WhatsApp reminder to students below 70%',
      'Message the students with outstanding fees',
      'Notify parents of the failing students',
    ];
    for (const q of cases) {
      const intent = detectActionIntent(q);
      expect(intent.actionable).toBe(true);
      expect(intent.actionType).toBe('send_whatsapp_template');
    }
  });

  it('detects follow-up phrases', () => {
    const cases = [
      'Create a follow-up for students with low attendance',
      'Add a follow-up for the unpaid students',
      'Make a task for the teacher about absent students',
      'Remind me to check on these students',
    ];
    for (const q of cases) {
      const intent = detectActionIntent(q);
      expect(intent.actionable).toBe(true);
      expect(intent.actionType).toBe('create_follow_up');
    }
  });

  it('prefers send over follow-up when both words appear', () => {
    const intent = detectActionIntent(
      'Send reminders about overdue follow-ups to students',
    );
    expect(intent.actionType).toBe('send_whatsapp_template');
  });

  it('returns informational for read-only questions', () => {
    const intent = detectActionIntent('Which batch has the lowest attendance?');
    expect(intent.actionable).toBe(false);
    expect(intent.actionType).toBeNull();
  });
});

describe('detectUnsupportedAction', () => {
  it('rejects destructive phrasing', () => {
    for (const phrase of [
      'Delete all students below 50%',
      'Remove low-attendance students',
      'Refund all outstanding fees',
      'Edit marks for the test',
      'Change mark for yesterday',
      'Mark attendance for last week',
      'Cancel admission for the failing student',
    ]) {
      expect(detectUnsupportedAction(phrase)).not.toBeNull();
    }
  });

  it('allows supported action phrasing', () => {
    expect(detectUnsupportedAction('Send a reminder to students')).toBeNull();
    expect(detectUnsupportedAction('Create a follow-up task')).toBeNull();
  });
});

describe('detectActionDomain', () => {
  it('returns attendance when a percentage is present', () => {
    expect(detectActionDomain('Send to students below 75%')).toBe('attendance');
    expect(detectActionDomain('Show students with low attendance')).toBe(
      'attendance',
    );
    expect(detectActionDomain('Students who were absent yesterday')).toBe(
      'attendance',
    );
  });

  it('returns fees when money words appear and no attendance hits', () => {
    expect(detectActionDomain('Send to students with outstanding fees')).toBe(
      'fees',
    );
    expect(
      detectActionDomain('List students who have unpaid balance above ₹5k'),
    ).toBe('fees');
  });

  it('returns null when neither pool matches', () => {
    expect(detectActionDomain('Tell me a joke about coaching institutes')).toBeNull();
  });
});

describe('parseAttendanceThreshold', () => {
  it('parses percentages in the safe range', () => {
    expect(parseAttendanceThreshold('Below 75%')).toBe(75);
    expect(parseAttendanceThreshold('Less than 80 %')).toBe(80);
  });

  it('returns null for missing or out-of-range values', () => {
    expect(parseAttendanceThreshold('Just send a message')).toBeNull();
    expect(parseAttendanceThreshold('Below 0%')).toBeNull();
    expect(parseAttendanceThreshold('Below 100%')).toBeNull();
    expect(parseAttendanceThreshold('Below 150%')).toBeNull();
  });
});

describe('parseFeeFloor', () => {
  it('parses rupee amounts', () => {
    expect(parseFeeFloor('Outstanding more than ₹10,000')).toBe(10000);
    expect(parseFeeFloor('Above Rs 5000')).toBe(5000);
  });

  it('parses the k-suffix shorthand', () => {
    expect(parseFeeFloor('More than ₹15k')).toBe(15000);
    expect(parseFeeFloor('Above 5 thousand')).toBe(5000);
  });

  it('returns null when no amount is given', () => {
    expect(parseFeeFloor('Outstanding fees')).toBeNull();
  });
});

describe('request length', () => {
  it('REQUEST_MAX_LENGTH is 2000 (matches copilot)', () => {
    expect(REQUEST_MAX_LENGTH).toBe(2000);
  });
});

describe('expiry helpers', () => {
  it('isPlanExpired returns true for past and unparseable timestamps', () => {
    expect(isPlanExpired(new Date(Date.now() - 1000).toISOString())).toBe(true);
    expect(isPlanExpired('not-a-date')).toBe(true);
  });

  it('isPlanExpired returns false for a future timestamp', () => {
    expect(isPlanExpired(new Date(Date.now() + 60_000).toISOString())).toBe(
      false,
    );
  });

  it('isoHoursFromNow honours the hour delta', () => {
    const base = new Date('2026-08-26T00:00:00.000Z');
    const out = isoHoursFromNow(24, base);
    expect(new Date(out).getTime() - base.getTime()).toBe(24 * 3_600_000);
  });

  it('PLAN_TTL_HOURS matches the migration cap', () => {
    expect(PLAN_TTL_HOURS).toBe(24);
  });
});

describe('selectTargets', () => {
  it('returns empty for null domain', () => {
    const out = selectTargets(emptyPools(null));
    expect(out.kind).toBe('empty');
  });

  it('returns the matching pool for the active domain', () => {
    const a = candidate('a-1');
    const b = candidate('a-2');
    const out = selectTargets({
      domain: 'attendance',
      attendanceCandidates: [a, b],
      feeCandidates: [],
    });
    expect(out.kind).toBe('selected');
    if (out.kind === 'selected') {
      expect(out.targets).toHaveLength(2);
    }
  });

  it('deduplicates by admission id', () => {
    const out = selectTargets({
      domain: 'fees',
      attendanceCandidates: [],
      feeCandidates: [candidate('dup'), candidate('dup'), candidate('other')],
    });
    expect(out.kind).toBe('selected');
    if (out.kind === 'selected') {
      const ids = out.targets.map((t) => t.admissionId);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});

describe('buildPlanActions', () => {
  it('refuses plans with zero candidates', () => {
    const out = buildPlanActions({
      actionType: 'send_whatsapp_template',
      pools: emptyPools('attendance'),
      reason: 'attendance below 75%',
    });
    expect(out).toBeNull();
  });

  it('returns success under MAX_TARGETS', () => {
    const candidates = Array.from({ length: 5 }, (_, i) => candidate(`a-${i}`));
    const out = buildPlanActions({
      actionType: 'send_whatsapp_template',
      pools: {
        domain: 'attendance',
        attendanceCandidates: candidates,
        feeCandidates: [],
      },
      reason: 'attendance below 75%',
    });
    expect(out).not.toBeNull();
    expect(out?.kind).toBe('success');
  });

  it('returns exceeded when more than MAX_TARGETS candidates match', () => {
    const candidates = Array.from({ length: MAX_TARGETS + 5 }, (_, i) =>
      candidate(`a-${i}`),
    );
    const out = buildPlanActions({
      actionType: 'create_follow_up',
      pools: {
        domain: 'attendance',
        attendanceCandidates: candidates,
        feeCandidates: [],
      },
      reason: 'attendance below 75%',
    });
    expect(out).not.toBeNull();
    expect(out?.kind).toBe('exceeded');
    if (out?.kind === 'exceeded') {
      expect(out.matchCount).toBeGreaterThan(MAX_TARGETS);
      expect(out.maxTargets).toBe(MAX_TARGETS);
    }
  });

  it('trims the reason to a sane display length', () => {
    const longReason = 'a'.repeat(5000);
    const out = buildPlanActions({
      actionType: 'send_whatsapp_template',
      pools: {
        domain: 'attendance',
        attendanceCandidates: [candidate('a-1')],
        feeCandidates: [],
      },
      reason: longReason,
    });
    expect(out?.kind).toBe('success');
    if (out?.kind === 'success') {
      const reason = out.actions[0]?.reason ?? '';
      expect(reason.length).toBeLessThanOrEqual(300);
    }
  });
});