import { format } from 'date-fns';

import type { SenderType } from '@/types';
import type { StudentCommunicationMessage } from './service';

// ------------------------------------------------------------
// Direction
// ------------------------------------------------------------

export type MessageDirection = 'inbound' | 'outbound';

/**
 * Map a raw `messages.sender_type` onto a display direction. Staff
 * sends persist as 'agent' (human composer), automation/Flow/AI
 * sends as 'bot' — both are outbound from the institute's point of
 * view; 'customer' is the student/guardian side.
 */
export function messageDirection(senderType: string): MessageDirection {
  return senderType === 'customer' ? 'inbound' : 'outbound';
}

/** Short speaker label for a bubble ("You" vs the other party). */
export function directionLabel(direction: MessageDirection): string {
  return direction === 'outbound' ? 'You' : 'Student';
}

/** True when the row was written by a human agent (vs bot/system). */
export function isAgentAuthored(message: StudentCommunicationMessage): boolean {
  return (message.senderType as SenderType) === 'agent';
}

// ------------------------------------------------------------
// Ordering
// ------------------------------------------------------------

/**
 * Storage order is newest-first (`created_at DESC`, matching every
 * other history endpoint); a chat-style thread reads oldest at the
 * top. Sort ascending by timestamp with a stable id tie-break so two
 * messages sharing a timestamp never flip between renders.
 */
export function sortMessagesForDisplay(
  messages: StudentCommunicationMessage[],
): StudentCommunicationMessage[] {
  return [...messages].sort((a, b) => {
    if (a.createdAt !== b.createdAt) {
      return a.createdAt < b.createdAt ? -1 : 1;
    }
    return a.id < b.id ? -1 : 1;
  });
}

/** True when a snapshot/history has nothing renderable. */
export function isEmptyHistory(messages: StudentCommunicationMessage[]): boolean {
  return messages.length === 0;
}

// ------------------------------------------------------------
// Bubble presentation
// ------------------------------------------------------------

const STATUS_BADGE_CLASSES: Record<string, string> = {
  sending: 'border-border bg-muted text-muted-foreground',
  sent: 'border-border bg-muted text-muted-foreground',
  delivered: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  read: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  failed: 'border-red-500/40 bg-red-500/15 text-red-600 dark:text-red-400',
};

/** Badge classes for a delivery status; unknown values degrade safely. */
export function statusBadgeClass(status: string): string {
  return STATUS_BADGE_CLASSES[status] ?? STATUS_BADGE_CLASSES.sent;
}

/** Human label for a delivery status. */
export function statusLabel(status: string): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

/**
 * Best displayable body for a message row: the persisted content
 * when present, else a sensible fallback for template/media-only
 * rows (the send core stores the substituted body for templates, but
 * older rows may legitimately carry only the template name).
 */
export function previewTextFor(message: StudentCommunicationMessage): string {
  if (message.contentText && message.contentText.trim() !== '') {
    return message.contentText;
  }
  if (message.templateName) return `Template: ${message.templateName}`;
  if (message.mediaUrl) return '(media message)';
  return '(empty message)';
}

// ------------------------------------------------------------
// Timestamps
// ------------------------------------------------------------

/** Compact wall-clock stamp used on bubbles, e.g. "Aug 25, 14:05". */
export function formatMessageTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return format(date, 'MMM d, HH:mm');
}
