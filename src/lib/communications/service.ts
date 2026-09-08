// ============================================================
// Student communications service — Phase 9.
//
// The read/send surface behind the Student Detail communication
// drawer. It deliberately adds NO parallel messaging system:
//
//   - history = the existing conversations/messages rows for the
//     admission's contact, scoped by account_id on every query,
//   - sending delegates to the shared WhatsApp core
//     (`sendMessageToConversation`) — the same path as the inbox,
//     contact detail and public API — so Meta plumbing, message
//     persistence and flow-pausing behaviour cannot drift,
//   - conversation resolution follows the one-conversation-per-
//     (account, contact) convention (migration 036): oldest row wins,
//     create on miss with the caller as audit user,
//   - every operation takes an accountId derived from the
//     authenticated server context (never client-supplied); a foreign
//     or unknown admission is a plain CommunicationsNotFoundError so
//     foreign IDs are indistinguishable from missing ones.
//
// Mirrors the architecture of src/lib/exams|fees/service.ts.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import {
  sendMessageToConversation,
} from '@/lib/whatsapp/send-message'
import {
  validateCommunicationAdmissionId,
  validateSendMessageBody,
} from './validation'

// ------------------------------------------------------------
// Errors - same convention as attendance/fees/exams services.
// ------------------------------------------------------------

export class CommunicationsValidationError extends Error {
  readonly status = 400 as const
  constructor(message: string) {
    super(message)
    this.name = 'CommunicationsValidationError'
  }
}

export class CommunicationsNotFoundError extends Error {
  readonly status = 404 as const
  constructor(message: string) {
    super(message)
    this.name = 'CommunicationsNotFoundError'
  }
}

function throwDbError(what: string): never {
  throw new Error(`Failed to ${what}`)
}

/** True when a Postgres error is a UNIQUE-constraint violation. */
function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null
  if (!e) return false
  return (
    e.code === '23505' || /duplicate key|unique constraint/i.test(e.message ?? '')
  )
}

// ------------------------------------------------------------
// Row / response shapes (camelCase, like the exams service)
// ------------------------------------------------------------

export interface StudentContactContext {
  id: string;
  name: string | null;
  phone: string | null;
}

export interface StudentCommunicationMessage {
  id: string;
  conversationId: string;
  /** Raw messages.sender_type: 'customer' | 'agent' | 'bot'. */
  senderType: string;
  /** Raw messages.content_type ('text', 'template', ...). */
  contentType: string;
  contentText: string | null;
  mediaUrl: string | null;
  templateName: string | null;
  /** Delivery status: sending/sent/delivered/read/failed. */
  status: string;
  createdAt: string;
}

export interface StudentCommunicationsSnapshot {
  contact: StudentContactContext | null;
  /** Enrollment display context for the drawer header. */
  courseName: string | null;
  batchName: string | null;
  /** The account-scoped conversation id, or null when none exists yet. */
  conversationId: string | null;
  /** Newest-first, capped at MESSAGES_HISTORY_LIMIT. */
  messages: StudentCommunicationMessage[];
}

export type SendStudentMessageBody = Record<string, unknown>;

export interface SendStudentMessageResult {
  messageId: string;
  whatsappMessageId: string;
  conversationId: string;
  /** Fresh authoritative history including the message just sent. */
  snapshot: StudentCommunicationsSnapshot;
}

const ADMISSION_CONTEXT_SELECT = `
  id, account_id, contact_id,
  contact:contacts(id, name, phone),
  course:courses(id, name),
  batch:batches(id, name)
`

const MESSAGE_SELECT = `
  id, conversation_id, sender_type, content_type, content_text,
  media_url, template_name, status, created_at
`

/**
 * How much history one student view needs. The full thread stays in
 * the inbox; this is an operational recap, not a second inbox.
 */
export const MESSAGES_HISTORY_LIMIT = 50;

interface AdmissionContextRow {
  id: string;
  account_id: string;
  contact_id: string | null;
  contact?: { id: string; name: string | null; phone: string | null } | null;
  course?: { id: string; name: string } | null;
  batch?: { id: string; name: string } | null;
}

// ------------------------------------------------------------
// Shared helpers
// ------------------------------------------------------------

function throwIfError(
  error: { message?: string } | null,
  fallback: string,
): void {
  if (error) throw new Error(error.message ?? fallback)
}

/**
 * Load the admission's communication context scoped to the account.
 * A foreign or unknown admission throws the SAME not-found error so
 * callers cannot distinguish the two.
 */
async function getAdmissionContextOrThrow(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
): Promise<AdmissionContextRow> {
  const invalid = validateCommunicationAdmissionId(admissionId)
  if (invalid) throw new CommunicationsValidationError(invalid)

  const { data, error } = await db
    .from('admissions')
    .select(ADMISSION_CONTEXT_SELECT)
    .eq('account_id', accountId)
    .eq('id', admissionId)
    .maybeSingle()
  if (error) throwDbError('load admission')
  if (!data) throw new CommunicationsNotFoundError('Admission not found')
  // supabase-js types infer FK embeds as arrays; PostgREST actually
  // returns single objects for many-to-one embeds, so widen first.
  return data as unknown as AdmissionContextRow
}

function toSnapshot(
  admission: AdmissionContextRow | null,
  conversationId: string | null,
  messages: StudentCommunicationMessage[],
): StudentCommunicationsSnapshot {
  return {
    contact: admission?.contact
      ? {
          id: admission.contact.id,
          name: admission.contact.name ?? null,
          phone: admission.contact.phone ?? null,
        }
      : null,
    courseName: admission?.course?.name ?? null,
    batchName: admission?.batch?.name ?? null,
    conversationId,
    messages,
  }
}

function mapMessageRow(row: Record<string, unknown>): StudentCommunicationMessage {
  return {
    id: String(row['id']),
    conversationId: String(row['conversation_id']),
    senderType: String(row['sender_type'] ?? 'agent'),
    contentType: String(row['content_type'] ?? 'text'),
    contentText: (row['content_text'] as string | null) ?? null,
    mediaUrl: (row['media_url'] as string | null) ?? null,
    templateName: (row['template_name'] as string | null) ?? null,
    status: String(row['status'] ?? 'sent'),
    createdAt: String(row['created_at']),
  };
}

/**
 * Resolve the account-scoped conversation for a contact without ever
 * creating one — history reads must stay side-effect free.
 */
async function findConversationId(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<string | null> {
  const { data, error } = await db
    .from('conversations')
    .select('id')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .order('created_at', { ascending: true })
    .limit(1)
  throwIfError(error, 'resolve conversation')
  return data && data.length > 0 ? data[0].id : null;
}

async function loadMessages(
  db: SupabaseClient,
  conversationId: string,
): Promise<StudentCommunicationMessage[]> {
  const { data, error } = await db
    .from('messages')
    .select(MESSAGE_SELECT)
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(MESSAGES_HISTORY_LIMIT)
  throwIfError(error, 'load messages')
  return (data ?? []).map((row) => mapMessageRow(row as Record<string, unknown>));
}

// ------------------------------------------------------------
// Read path
// ------------------------------------------------------------

/**
 * Authoritative communication snapshot for one student: their linked
 * contact, the account-scoped conversation id and the newest-first
 * message history. Safe for admissions without a contact or with no
 * conversation yet — both yield an empty, non-error snapshot.
 */
export async function getStudentCommunications(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
): Promise<StudentCommunicationsSnapshot> {
  const admission = await getAdmissionContextOrThrow(db, accountId, admissionId);
  if (!admission.contact_id) {
    // Admissions always carry a contact today (NOT NULL FK), but the
    // column is nullable at the type level — degrade gracefully
    // instead of querying conversations for `null`.
    return toSnapshot(admission, null, []);
  }

  const conversationId = await findConversationId(
    db,
    accountId,
    admission.contact_id,
  );
  if (!conversationId) {
    return toSnapshot(admission, null, []);
  }

  const messages = await loadMessages(db, conversationId);
  return toSnapshot(admission, conversationId, messages);
}

// ------------------------------------------------------------
// Write path
// ------------------------------------------------------------

/**
 * Find or create the single conversation for (account, contact) —
 * the exact convention the dashboard send route and inbound webhook
 * share. Oldest row wins so duplicates predating migration 036
 * converge on the canonical survivor instead of multiplying.
 */
async function findOrCreateConversationId(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  contactId: string,
): Promise<string> {
  const existing = await findConversationId(db, accountId, contactId);
  if (existing) return existing;

  const { data: created, error } = await db
    .from('conversations')
    .insert({
      account_id: accountId,
      user_id: userId,
      contact_id: contactId,
    })
    .select('id')
    .single()

  if (error || !created) {
    // Lost a race against a concurrent create (unique index,
    // migration 036) — re-resolve the winning row rather than fail.
    if (isUniqueViolation(error)) {
      const raced = await findConversationId(db, accountId, contactId);
      if (raced) return raced;
    }
    console.error(
      '[communications] conversation create error:',
      error?.message ?? 'no row returned',
    );
    throwDbError('open a conversation for this student');
  }
  return created.id;
}

/**
 * Validate and send one message to a student's WhatsApp thread, then
 * re-read the authoritative history so the caller never renders an
 * optimistic guess.
 *
 * Body contract (validated by validateSendMessageBody):
 *   { mode: 'text', text }
 *   { mode: 'template', template_name, template_language?,
 *     template_params?, template_message_params? }
 *
 * Throws CommunicationsValidationError (400),
 * CommunicationsNotFoundError (404), and lets the send core's
 * SendMessageError propagate untouched so routes map it exactly like
 * /api/whatsapp/send does.
 */
export async function sendStudentMessage(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  admissionId: string,
  body: unknown,
): Promise<SendStudentMessageResult> {
  // 1. Shape validation first — no DB round trips for bad requests.
  const invalid = validateCommunicationAdmissionId(admissionId);
  if (invalid) throw new CommunicationsValidationError(invalid);
  const bodyError = validateSendMessageBody(body);
  if (bodyError) throw new CommunicationsValidationError(bodyError);

  const input = body as SendStudentMessageBody;

  // 2. Ownership: the admission must belong to the caller's account.
  const admission = await getAdmissionContextOrThrow(db, accountId, admissionId);
  if (!admission.contact_id) {
    throw new CommunicationsNotFoundError(
      'Admission not found',
    );
  }

  // 3. Resolve the trusted conversation server-side (find or create).
  const conversationId = await findOrCreateConversationId(
    db,
    accountId,
    userId,
    admission.contact_id,
  );

  // 4. Delegate to the shared send core — identical behaviour to the
  // inbox: validates again, sends via Meta with phone-variant retry,
  // persists the message, pauses active flow runs.
  const result = await sendMessageToConversation(db, accountId, {
    conversationId,
    messageType: input['mode'] === 'template' ? 'template' : 'text',
    contentText: typeof input['text'] === 'string' ? input['text'] : null,
    templateName:
      typeof input['template_name'] === 'string'
        ? input['template_name']
        : null,
    templateLanguage:
      typeof input['template_language'] === 'string'
        ? input['template_language']
        : null,
    templateParams: Array.isArray(input['template_params'])
      ? (input['template_params'] as string[])
      : undefined,
    templateMessageParams:
      input['template_message_params'] != null &&
      typeof input['template_message_params'] === 'object'
        ? input['template_message_params']
        : undefined,
  });

  // 5. Authoritative refresh — the response carries the persisted
  // message, so the UI updates from DB truth, not optimism.
  const snapshot = await getStudentCommunications(db, accountId, admissionId);

  return {
    messageId: result.messageId,
    whatsappMessageId: result.whatsappMessageId,
    conversationId,
    snapshot,
  };
}

/**
 * Resolve (and create on miss) the account-scoped WhatsApp conversation
 * for a student's admission — the EXACT resolution path
 * `sendStudentMessage` uses, exported for the smart follow-ups
 * automation engine (Phase 10) so automated sends cannot drift from
 * staff sends.
 *
 * A foreign or unknown admission throws the SAME not-found error as
 * every other operation here; an admission without a contact is also
 * not-found (nothing to message).
 */
export async function resolveStudentConversation(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  admissionId: string,
): Promise<string> {
  const admission = await getAdmissionContextOrThrow(
    db,
    accountId,
    admissionId,
  );
  if (!admission.contact_id) {
    throw new CommunicationsNotFoundError('Admission not found');
  }
  return findOrCreateConversationId(db, accountId, userId, admission.contact_id);
}

/**
 * Resolve the account-scoped student DISPLAY NAME for an admission —
 * the same contact identity `resolveStudentConversation` uses to find
 * the WhatsApp conversation. Exposed for the `installment_reminder`
 * automation (Phase 2B Step 4) so its WhatsApp template can embed the
 * student's name without ever trusting a client-supplied value.
 *
 * Returns null when the admission has no contact or the contact has no
 * name — callers treat that as a missing-value signal (the template
 * resolver rejects it rather than injecting a blank).
 *
 * A foreign or unknown admission throws the SAME not-found error as
 * every other operation here.
 */
export async function resolveStudentName(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
): Promise<string | null> {
  const admission = await getAdmissionContextOrThrow(
    db,
    accountId,
    admissionId,
  );
  return admission.contact?.name ?? null;
}

