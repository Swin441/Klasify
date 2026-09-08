// ============================================================
// Smart follow-ups UI helper tests — pure display behaviour.
// ============================================================

import { describe, expect, it } from 'vitest';

import {
  describeTrigger,
  followUpStatusBadgeClass,
  followUpStatusLabel,
  formatQueueTimestamp,
  messageBadgeClass,
  messageStatusLabel,
  pendingCountOf,
  sortFollowUpsDesc,
  triggerLabel,
} from './ui';

describe('trigger labels (#35)', () => {
  it('labels every MVP trigger', () => {
    expect(triggerLabel('attendance_absent')).toBe('Absence follow-up');
    expect(triggerLabel('low_attendance')).toBe('Low attendance alert');
    expect(triggerLabel('fee_outstanding')).toBe('Fee outstanding reminder');
    expect(triggerLabel('admission_welcome')).toBe('New admission welcome');
    expect(triggerLabel('exam_result')).toBe('Exam result notification');
    expect(triggerLabel('installment_reminder')).toBe(
      'Installment payment reminder',
    );
  });

  it('falls back safely for unknown values', () => {
    expect(triggerLabel('unknown_key')).toBe('Automation');
    expect(triggerLabel(null)).toBe('Automation');
  });
});

describe('trigger descriptions', () => {
  it('describes each trigger as a WHEN sentence', () => {
    expect(describeTrigger('attendance_absent')).toMatch(/^When a student is marked absent$/);
    expect(describeTrigger('low_attendance')).toMatch(/^When a student/);
    expect(describeTrigger('fee_outstanding')).toMatch(/^When a student has outstanding fees/);
    expect(describeTrigger('admission_welcome')).toMatch(/^When a new student is admitted$/);
    expect(describeTrigger('exam_result')).toMatch(/^When exam results are saved$/);
    expect(describeTrigger('installment_reminder')).toMatch(
      /^When an installment payment is due soon or overdue$/,
    );
  });

  it('falls back for unknown triggers', () => {
    expect(describeTrigger('mystery')).toMatch(/^When an automation event happens$/);
  });
});

describe('follow-up status mapping (#32)', () => {
  it('maps statuses to capitalised labels', () => {
    expect(followUpStatusLabel('pending')).toBe('Pending');
    expect(followUpStatusLabel('completed')).toBe('Completed');
    expect(followUpStatusLabel('dismissed')).toBe('Dismissed');
  });

  it('degrades unknown statuses instead of crashing', () => {
    expect(followUpStatusLabel('weird')).toBe('weird');
    expect(followUpStatusLabel(null)).toBe('Unknown');
  });

  it('gives each status a distinct badge class', () => {
    const classes = new Set(
      ['pending', 'completed', 'dismissed'].map((status) =>
        followUpStatusBadgeClass(status),
      ),
    );
    expect(classes.size).toBe(3);
    expect(followUpStatusBadgeClass('pending')).toMatch(/amber/);
    expect(followUpStatusBadgeClass('completed')).toMatch(/emerald/);
    expect(followUpStatusBadgeClass('dismissed')).toMatch(/muted/);
  });
});

describe('whatsapp outcome mapping', () => {
  it('labels sent/failed and renders an em dash when nothing was attempted', () => {
    expect(messageStatusLabel('sent')).toBe('WhatsApp sent');
    expect(messageStatusLabel('failed')).toBe('WhatsApp failed');
    expect(messageStatusLabel(null)).toBe('\u2014');
  });

  it('styles failures red and successes green', () => {
    expect(messageBadgeClass('sent')).toMatch(/emerald/);
    expect(messageBadgeClass('failed')).toMatch(/red/);
    expect(messageBadgeClass(null)).toMatch(/muted/);
  });
});

describe('sorting and counting (#33, #34)', () => {
  const rows = [
    { id: 'a', createdAt: '2026-01-01T10:00:00Z', status: 'pending' },
    { id: 'b', createdAt: '2026-01-02T09:00:00Z', status: 'completed' },
    { id: 'c', createdAt: '2026-01-02T09:00:00Z', status: 'pending' },
    { id: 'd', createdAt: '2026-01-03T08:00:00Z', status: 'dismissed' },
  ];

  it('sorts newest-created first with stable id ties', () => {
    const sorted = sortFollowUpsDesc(rows);
    expect(sorted.map((r) => r.id)).toEqual(['d', 'b', 'c', 'a']);
  });

  it('never mutates the input array', () => {
    const original = [...rows];
    sortFollowUpsDesc(rows);
    expect(rows).toEqual(original);
  });

  it('counts pending rows only', () => {
    expect(pendingCountOf(rows)).toBe(2);
    expect(pendingCountOf([])).toBe(0);
  });
});

describe('timestamp formatting', () => {
  it('formats a valid ISO timestamp without crashing', () => {
    const text = formatQueueTimestamp('2026-08-25T06:30:00.000Z');
    expect(text).not.toBe('\u2014');
    expect(text.length).toBeGreaterThan(4);
  });

  it('renders an em dash for missing or invalid values', () => {
    expect(formatQueueTimestamp(null)).toBe('\u2014');
    expect(formatQueueTimestamp('')).toBe('\u2014');
    expect(formatQueueTimestamp('not-a-date')).toBe('\u2014');
  });
});
