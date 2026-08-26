// ============================================================
// Smart follow-ups validation tests — real domain behaviour, no I/O.
// ============================================================

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_LOW_ATTENDANCE_THRESHOLD,
  FOLLOW_UP_ACTION_STATUSES,
  QUEUE_STATUS_FILTERS,
  RULE_KEYS_LIST,
  isFollowUpActionStatus,
  isRuleKey,
  normalizeRulePatch,
  validateFollowUpId,
  validateFollowUpStatusInput,
  validateQueueStatusFilter,
  validateRuleId,
  validateThresholdValue,
} from './validation';

const UUID = '11111111-1111-4111-8111-111111111111';
const OTHER_UUID = '22222222-2222-4222-8222-222222222222';

describe('trigger vocabulary', () => {
  it('exposes exactly the five MVP triggers', () => {
    expect(RULE_KEYS_LIST).toHaveLength(5);
    expect([...RULE_KEYS_LIST]).toEqual([
      'attendance_absent',
      'low_attendance',
      'fee_outstanding',
      'admission_welcome',
      'exam_result',
    ]);
  });

  it('accepts known rule keys and rejects everything else', () => {
    for (const key of RULE_KEYS_LIST) {
      expect(isRuleKey(key)).toBe(true);
    }
    expect(isRuleKey('keyword_reply')).toBe(false);
    expect(isRuleKey(undefined)).toBe(false);
    expect(isRuleKey(42)).toBe(false);
  });
});

describe('uuid params', () => {
  it('accepts valid uuids', () => {
    expect(validateRuleId(UUID)).toBeNull();
    expect(validateFollowUpId(OTHER_UUID)).toBeNull();
  });

  it('rejects garbage and empty values', () => {
    expect(validateRuleId('not-a-uuid')).toMatch(/required/);
    expect(validateFollowUpId('')).toMatch(/required/);
    expect(validateFollowUpId(null)).toMatch(/required/);
  });
});

describe('threshold validation', () => {
  it('accepts whole numbers 1..99 including numeric strings', () => {
    expect(validateThresholdValue(75)).toBeNull();
    expect(validateThresholdValue('75')).toBeNull();
    expect(validateThresholdValue(' 80 ')).toBeNull();
    expect(validateThresholdValue(DEFAULT_LOW_ATTENDANCE_THRESHOLD)).toBeNull();
    expect(validateThresholdValue(1)).toBeNull();
    expect(validateThresholdValue(99)).toBeNull();
  });

  it('rejects floats, out-of-range values and non-numbers', () => {
    expect(validateThresholdValue(7.5)).toMatch(/whole number/);
    expect(validateThresholdValue(0)).toMatch(/between 1 and 99/);
    expect(validateThresholdValue(100)).toMatch(/between 1 and 99/);
    expect(validateThresholdValue(-5)).toMatch(/between 1 and 99/);
    expect(validateThresholdValue('abc')).toMatch(/whole number/);
    expect(validateThresholdValue('')).toMatch(/whole number/);
    expect(validateThresholdValue(null)).toMatch(/whole number/);
  });
});

describe('normalizeRulePatch', () => {
  it('returns an empty patch for an empty object', () => {
    const { error, patch } = normalizeRulePatch({});
    expect(error).toBeNull();
    expect(patch).toEqual({});
  });

  it('rejects non-object bodies', () => {
    expect(normalizeRulePatch(null).error).toMatch(/JSON object/);
    expect(normalizeRulePatch([1]).error).toMatch(/JSON object/);
    expect(normalizeRulePatch('x').error).toMatch(/JSON object/);
  });

  it('normalises a full patch and trims the name', () => {
    const { error, patch } = normalizeRulePatch({
      enabled: false,
      name: '  Low attendance alert  ',
      threshold: '70',
      template_id: UUID,
    });
    expect(error).toBeNull();
    expect(patch).toEqual({
      enabled: false,
      name: 'Low attendance alert',
      threshold: 70,
      template_id: UUID,
    });
  });

  it('allows explicit null to clear threshold/template', () => {
    const { error, patch } = normalizeRulePatch({
      threshold: null,
      template_id: null,
    });
    expect(error).toBeNull();
    expect(patch.threshold).toBeNull();
    expect(patch.template_id).toBeNull();
  });

  it('rejects wrong-typed fields', () => {
    expect(normalizeRulePatch({ enabled: 'yes' }).error).toMatch(/boolean/);
    expect(normalizeRulePatch({ name: '' }).error).toMatch(/empty/);
    expect(normalizeRulePatch({ name: 'x'.repeat(121) }).error).toMatch(
      /at most 120/,
    );
    expect(normalizeRulePatch({ threshold: 150 }).error).toMatch(/between 1 and 99/);
    expect(normalizeRulePatch({ template_id: 'nope' }).error).toMatch(/UUID/);
    expect(normalizeRulePatch({ template_id: 5 }).error).toMatch(/UUID or null/);
  });

  it('ignores unknown fields instead of rejecting them', () => {
    const { error, patch } = normalizeRulePatch({
      webhook_url: 'https://example.com',
      enabled: true,
    });
    expect(error).toBeNull();
    expect(patch).toEqual({ enabled: true });
  });
});

describe('follow-up status transitions', () => {
  it('accepts exactly completed | dismissed', () => {
    expect(FOLLOW_UP_ACTION_STATUSES).toEqual(['completed', 'dismissed']);
    for (const status of FOLLOW_UP_ACTION_STATUSES) {
      expect(validateFollowUpStatusInput(status)).toBeNull();
      expect(isFollowUpActionStatus(status)).toBe(true);
    }
  });

  it('rejects reopening and arbitrary statuses', () => {
    expect(validateFollowUpStatusInput('pending')).toMatch(
      /completed.*dismissed|dismissed.*completed/,
    );
    expect(validateFollowUpStatusInput('cancelled')).toMatch(/completed|dismissed/);
    expect(validateFollowUpStatusInput(null)).toBeTruthy();
  });
});

describe('queue status filters', () => {
  it('accepts the three statuses plus all', () => {
    expect([...QUEUE_STATUS_FILTERS]).toEqual([
      'pending',
      'completed',
      'dismissed',
      'all',
    ]);
    for (const filter of QUEUE_STATUS_FILTERS) {
      expect(validateQueueStatusFilter(filter)).toBeNull();
    }
  });

  it('rejects unknown filters', () => {
    expect(validateQueueStatusFilter('today')).toMatch(/status must be one of/);
    expect(validateQueueStatusFilter(null)).toMatch(/status must be one of/);
  });
});
