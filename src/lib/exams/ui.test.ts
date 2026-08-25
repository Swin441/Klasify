// ============================================================
// Unit tests for src/lib/exams/ui.ts - pure display helpers.
// ============================================================

import { describe, expect, it } from 'vitest';
import {
  examStatusLabel,
  examStatusBadgeClass,
  formatMarkValue,
  formatScore,
} from './ui';

describe('formatScore', () => {
  it('renders obtained/maximum with trimmed decimals', () => {
    expect(formatScore(160, 250)).toBe('160/250');
    expect(formatScore(78.5, 100)).toBe('78.5/100');
  });

  it('stays honest for missing values', () => {
    expect(formatScore(null, 250)).toBe('—');
    expect(formatScore(10, null)).toBe('—');
    expect(formatScore(undefined, undefined)).toBe('—');
    expect(formatScore(0, 100)).toBe('0/100');
  });
});

describe('formatMarkValue', () => {
  it('trims trailing zeros without floating-point noise', () => {
    expect(formatMarkValue(78)).toBe('78');
    expect(formatMarkValue(78.5)).toBe('78.5');
    expect(formatMarkValue(0.1 + 0.2)).toBe('0.3');
  });
});

describe('exam status helpers', () => {
  it('labels and styles every known status', () => {
    expect(examStatusLabel('scheduled')).toBe('Scheduled');
    expect(examStatusLabel('completed')).toBe('Completed');
    expect(examStatusLabel('cancelled')).toBe('Cancelled');
    for (const status of ['scheduled', 'completed', 'cancelled']) {
      expect(examStatusBadgeClass(status)).toContain('border-');
    }
  });

  it('falls back to the neutral style/label for unknown values', () => {
    expect(examStatusLabel('weird')).toBe('Scheduled');
    expect(examStatusBadgeClass(null)).toBe(examStatusBadgeClass('unknown'));
  });
});