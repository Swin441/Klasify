// ============================================================
// Unit tests for src/lib/communications/ui.ts — pure presentation
// helpers (ordering, direction mapping, badges, previews). No mocks;
// timezone-safe expectations are built from local Date components.
// ============================================================

import { describe, expect, it } from 'vitest';

import type { StudentCommunicationMessage } from './service';
import {
  directionLabel,
  formatMessageTimestamp,
  isEmptyHistory,
  isAgentAuthored,
  messageDirection,
  previewTextFor,
  sortMessagesForDisplay,
  statusBadgeClass,
  statusLabel,
} from './ui';

function msg(overrides: Partial<StudentCommunicationMessage>): StudentCommunicationMessage {
  return {
    id: 'm-1',
    conversationId: 'c-1',
    senderType: 'agent',
    contentType: 'text',
    contentText: 'Hello',
    mediaUrl: null,
    templateName: null,
    status: 'sent',
    createdAt: '2026-08-25T10:00:00.000Z',
    ...overrides,
  };
}

describe('sortMessagesForDisplay', () => {
  it('converts newest-first storage into chronological display order', () => {
    const stored = [
      msg({ id: 'm3', createdAt: '2026-08-25T12:00:00.000Z' }),
      msg({ id: 'm1', createdAt: '2026-08-24T08:00:00.000Z' }),
      msg({ id: 'm2', createdAt: '2026-08-25T09:30:00.000Z' }),
    ];
    const display = sortMessagesForDisplay(stored);
    expect(display.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('never mutates the caller’s array', () => {
    const stored = [msg({ id: 'b', createdAt: '2026-01-02T00:00:00.000Z' }), msg({ id: 'a', createdAt: '2026-01-01T00:00:00.000Z' })];
    sortMessagesForDisplay(stored);
    expect(stored.map((m) => m.id)).toEqual(['b', 'a']);
  });

  it('breaks timestamp ties deterministically by id', () => {
    const stored = [
      msg({ id: 'zz', createdAt: '2026-08-25T12:00:00.000Z' }),
      msg({ id: 'aa', createdAt: '2026-08-25T12:00:00.000Z' }),
    ];
    expect(sortMessagesForDisplay(stored).map((m) => m.id)).toEqual(['aa', 'zz']);
  });

  it('keeps a freshly sent authoritative message last (requirement 16)', () => {
    const history = [
      msg({ id: 'm2', createdAt: '2026-08-25T12:00:00.000Z' }),
      msg({ id: 'm1', createdAt: '2026-08-25T08:00:00.000Z' }),
    ];
    // What POST returns: the fresh snapshot including the just-sent row.
    const authoritative = [
      ...history,
      msg({ id: 'm3', createdAt: '2026-08-25T13:05:00.000Z', status: 'delivered' }),
    ];
    expect(sortMessagesForDisplay(authoritative).map((m) => m.id)).toEqual([
      'm1',
      'm2',
      'm3',
    ]);
  });
});

describe('messageDirection / directionLabel / isAgentAuthored', () => {
  it('maps customer rows to inbound and agent/bot rows to outbound', () => {
    expect(messageDirection('customer')).toBe('inbound');
    expect(messageDirection('agent')).toBe('outbound');
    expect(messageDirection('bot')).toBe('outbound');
  });

  it('labels directions for display', () => {
    expect(directionLabel('outbound')).toBe('You');
    expect(directionLabel('inbound')).toBe('Student');
  });

  it('distinguishes human agent sends from bot/system sends', () => {
    expect(isAgentAuthored(msg({ senderType: 'agent' }))).toBe(true);
    expect(isAgentAuthored(msg({ senderType: 'bot' }))).toBe(false);
  });
});

describe('statusBadgeClass / statusLabel', () => {
  it('gives failed its own (red) styling distinct from delivered', () => {
    expect(statusBadgeClass('failed')).toContain('red');
    expect(statusBadgeClass('failed')).not.toBe(statusBadgeClass('delivered'));
    // Read stays in the delivered (emerald) family as a stronger tint.
    expect(statusBadgeClass('read')).toContain('emerald');
    expect(statusBadgeClass('read')).not.toBe(statusBadgeClass('sent'));
  });

  it('degrades unknown statuses to the neutral sent styling', () => {
    expect(statusBadgeClass('mysterious')).toBe(statusBadgeClass('sent'));
  });

  it('humanises status labels', () => {
    expect(statusLabel('delivered')).toBe('Delivered');
    expect(statusLabel('read')).toBe('Read');
    expect(statusLabel('sending')).toBe('Sending');
  });
});

describe('previewTextFor', () => {
  it('prefers persisted content text', () => {
    expect(previewTextFor(msg({ contentText: 'Fee due tomorrow' }))).toBe(
      'Fee due tomorrow',
    );
  });

  it('falls back to the template name for template-only rows', () => {
    expect(
      previewTextFor(msg({ contentText: null, templateName: 'fee_reminder' })),
    ).toBe('Template: fee_reminder');
  });

  it('falls back to media and empty placeholders', () => {
    expect(previewTextFor(msg({ contentText: null, mediaUrl: 'https://x' }))).toBe(
      '(media message)',
    );
    expect(previewTextFor(msg({ contentText: null }))).toBe('(empty message)');
  });
});

describe('formatMessageTimestamp', () => {
  // Built from LOCAL components so the expectation is TZ-independent.
  const local = new Date(2026, 7, 25, 14, 5); // Aug 25 2026, 14:05 local

  it('renders a compact wall-clock stamp', () => {
    expect(formatMessageTimestamp(local.toISOString())).toBe('Aug 25, 14:05');
  });

  it('returns an empty string for garbage input instead of throwing', () => {
    expect(formatMessageTimestamp('not-a-date')).toBe('');
  });
});

describe('isEmptyHistory', () => {
  it('flags empty histories for the empty state', () => {
    expect(isEmptyHistory([])).toBe(true);
    expect(isEmptyHistory([msg({})])).toBe(false);
  });
});
