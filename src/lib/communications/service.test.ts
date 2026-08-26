// ============================================================
// Unit tests for src/lib/communications/service.ts.
//
// Same hand-rolled Supabase FIFO-mock style as attendance/fees/exams,
// with a call recorder (__calls) so multi-tenant SCOPING arguments -
// eq('account_id', ...) / eq('contact_id', ...) / eq('conversation_id',
// ...) - can be asserted as real business behaviour.
//
// ONLY the WhatsApp boundary is stubbed (sendMessageToConversation):
// everything above it - validation, ownership resolution, account
// scoping, conversation find-or-create and the authoritative refresh -
// runs the real service code against the fake DB.
// ============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('@/lib/whatsapp/send-message', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/whatsapp/send-message')>();
  return { ...actual, sendMessageToConversation: vi.fn() };
});

import {
  SendMessageError,
  sendMessageToConversation,
} from '@/lib/whatsapp/send-message';
import {
  CommunicationsNotFoundError,
  CommunicationsValidationError,
  getStudentCommunications,
  sendStudentMessage,
} from './service';

const sendMock = vi.mocked(sendMessageToConversation);

type QueryResult = { data: unknown; error: Record<string, unknown> | null };

const ok = (data: unknown): QueryResult => ({ data, error: null });
const fail = (error: Record<string, unknown>): QueryResult => ({
  data: null,
  error,
});

interface RecordedCall {
  table: string;
  method: string;
  args?: unknown[];
}

function makeDb(
  tables: Record<string, QueryResult | QueryResult[]>,
): SupabaseClient {
  const queues = new Map<string, QueryResult[]>();
  for (const [table, cfg] of Object.entries(tables)) {
    queues.set(table, Array.isArray(cfg) ? [...cfg] : [cfg]);
  }
  const calls: RecordedCall[] = [];

  const next = (table: string): QueryResult => {
    const queue = queues.get(table) ?? [];
    return queue.length > 0 ? (queue.shift() as QueryResult) : ok(null);
  };

  interface FakeBuilder {
    from: (t: string) => FakeBuilder;
    select: () => FakeBuilder;
    eq: (col: string, value: unknown) => FakeBuilder;
    in: (col: string, values: unknown[]) => FakeBuilder;
    order: () => FakeBuilder;
    limit: () => FakeBuilder;
    update: () => FakeBuilder;
    delete: () => FakeBuilder;
    insert: (payload: unknown) => FakeBuilder;
    upsert: (
      payload: unknown,
      opts?: Record<string, unknown>,
    ) => Promise<QueryResult>;
    maybeSingle: () => Promise<QueryResult>;
    single: () => Promise<QueryResult>;
    then: (
      resolve: (value: QueryResult) => unknown,
      reject?: (reason: unknown) => unknown,
    ) => Promise<unknown>;
  }

  function builder(table: string): FakeBuilder {
    const b = {
      from: (t: string) => builder(t),
      select: () => {
        calls.push({ table, method: 'select' });
        return builder(table);
      },
      eq: (col: string, value: unknown) => {
        calls.push({ table, method: 'eq', args: [col, value] });
        return builder(table);
      },
      in: (col: string, values: unknown[]) => {
        calls.push({ table, method: 'in', args: [col, values] });
        return builder(table);
      },
      order: () => builder(table),
      limit: () => builder(table),
      update: () => {
        calls.push({ table, method: 'update' });
        return builder(table);
      },
      delete: () => {
        calls.push({ table, method: 'delete' });
        return builder(table);
      },
      insert: (payload: unknown) => {
        calls.push({ table, method: 'insert', args: [payload] });
        return builder(table);
      },
      upsert: (payload: unknown, opts?: Record<string, unknown>) => {
        calls.push({
          table,
          method: 'upsert',
          args: [payload, opts ?? null],
        });
        return Promise.resolve(next(table));
      },
      maybeSingle: () => Promise.resolve(next(table)),
      single: () => Promise.resolve(next(table)),
    };
    return Object.assign(b as object, {
      then: (
        resolve: (value: QueryResult) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => Promise.resolve(next(table)).then(resolve, reject),
    }) as FakeBuilder;
  }

  const client = {
    from: (t: string) => builder(t),
  };
  return Object.assign(client as object, {
    __calls: calls,
  }) as unknown as SupabaseClient;
}

const callsOf = (db: SupabaseClient): RecordedCall[] =>
  (db as unknown as { __calls: RecordedCall[] }).__calls;

const eqCalls = (db: SupabaseClient, table: string) =>
  callsOf(db).filter((c) => c.table === table && c.method === 'eq');

// ------------------------------------------------------------
// Fixtures - IDs must be UUIDs wherever the service validates them
// ------------------------------------------------------------

const ACCOUNT_ID = 'acc-1';
const USER_ID = 'user-1';
const ADM_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddd01';
const OTHER_ADM_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddd02';
const CONTACT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01';
const CONV_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccc01';

function admissionRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: ADM_ID,
    account_id: ACCOUNT_ID,
    contact_id: CONTACT_ID,
    contact: { id: CONTACT_ID, name: 'Asha Rao', phone: '+919876543210' },
    course: { id: 'course-1', name: 'NEET Foundation' },
    batch: { id: 'batch-1', name: 'Morning Batch' },
    ...overrides,
  };
}

const historyRowsNewestFirst = [
  {
    id: 'm3',
    conversation_id: CONV_ID,
    sender_type: 'customer',
    content_type: 'text',
    content_text: 'When is class today?',
    media_url: null,
    template_name: null,
    status: 'delivered',
    created_at: '2026-08-25T12:00:00Z',
  },
  {
    id: 'm2',
    conversation_id: CONV_ID,
    sender_type: 'agent',
    content_type: 'template',
    content_text: 'Fee reminder sent',
    media_url: null,
    template_name: 'fee_reminder',
    status: 'read',
    created_at: '2026-08-25T09:00:00Z',
  },
];

const persistedSentRow = {
  id: 'm4',
  conversation_id: CONV_ID,
  sender_type: 'agent',
  content_type: 'text',
  content_text: 'Class starts at 6pm.',
  media_url: null,
  template_name: null,
  status: 'sent',
  created_at: '2026-08-25T13:05:00Z',
};

beforeEach(() => {
  // clearMocks handles per-test resets; keep an explicit default so a
  // forgotten stub fails loudly instead of silently "succeeding".
  sendMock.mockRejectedValue(
    new Error('sendMessageToConversation not stubbed'),
  );
});

// ------------------------------------------------------------
// Read path - getStudentCommunications (requirements 1-6)
// ------------------------------------------------------------

describe('getStudentCommunications', () => {
  it('rejects an invalid admission ID before any DB access', async () => {
    const db = makeDb({});

    await expect(
      getStudentCommunications(db, ACCOUNT_ID, 'not-a-uuid'),
    ).rejects.toThrow(CommunicationsValidationError);
    expect(callsOf(db)).toHaveLength(0);
  });

  it('returns the same safe 404 for foreign and unknown admissions', async () => {
    // A foreign admission belongs to another account; the account-
    // scoped lookup simply finds nothing - exactly like an unknown ID.
    const foreignDb = makeDb({ admissions: ok(null) });
    await expect(
      getStudentCommunications(foreignDb, ACCOUNT_ID, OTHER_ADM_ID),
    ).rejects.toThrow(new CommunicationsNotFoundError('Admission not found'));

    const unknownDb = makeDb({ admissions: ok(null) });
    await expect(
      getStudentCommunications(unknownDb, ACCOUNT_ID, OTHER_ADM_ID),
    ).rejects.toThrow(new CommunicationsNotFoundError('Admission not found'));

    // Both lookups were scoped to the caller's account.
    for (const db of [foreignDb, unknownDb]) {
      const scoped = eqCalls(db, 'admissions').find(
        (c) => c.args?.[0] === 'account_id',
      );
      expect(scoped?.args?.[1]).toBe(ACCOUNT_ID);
    }
  });

  it('handles an admission without a linked contact as an empty snapshot', async () => {
    const db = makeDb({
      admissions: ok(admissionRow({ contact_id: null, contact: null })),
    });

    const snapshot = await getStudentCommunications(db, ACCOUNT_ID, ADM_ID);

    expect(snapshot.contact).toBeNull();
    expect(snapshot.conversationId).toBeNull();
    expect(snapshot.messages).toEqual([]);
    // Must NOT probe conversations/messages when there is no contact.
    expect(callsOf(db).some((c) => c.table === 'conversations')).toBe(false);
    expect(callsOf(db).some((c) => c.table === 'messages')).toBe(false);
  });

  it('handles a contact without any conversation as empty history', async () => {
    const db = makeDb({
      admissions: ok(admissionRow()),
      conversations: ok([]), // find returns no rows
    });

    const snapshot = await getStudentCommunications(db, ACCOUNT_ID, ADM_ID);

    expect(snapshot.conversationId).toBeNull();
    expect(snapshot.messages).toEqual([]);
    expect(snapshot.courseName).toBe('NEET Foundation');
    expect(snapshot.batchName).toBe('Morning Batch');
    expect(callsOf(db).some((c) => c.table === 'messages')).toBe(false);
  });

  it('maps only this student\'s account-scoped history into typed rows', async () => {
    const db = makeDb({
      admissions: ok(admissionRow()),
      conversations: ok([{ id: CONV_ID }]),
      messages: ok(historyRowsNewestFirst),
    });

    const snapshot = await getStudentCommunications(db, ACCOUNT_ID, ADM_ID);

    expect(snapshot.contact).toEqual({
      id: CONTACT_ID,
      name: 'Asha Rao',
      phone: '+919876543210',
    });
    expect(snapshot.conversationId).toBe(CONV_ID);
    expect(snapshot.messages).toHaveLength(2);

    const [newest, older] = snapshot.messages;
    expect(newest).toMatchObject({
      id: 'm3',
      conversationId: CONV_ID,
      senderType: 'customer',
      contentType: 'text',
      contentText: 'When is class today?',
      status: 'delivered',
    });
    expect(older).toMatchObject({
      id: 'm2',
      senderType: 'agent',
      contentType: 'template',
      templateName: 'fee_reminder',
      status: 'read',
    });

    // Scoping is real behaviour, not decoration: every table query
    // carries the account filter; messages are fetched through THIS
    // conversation only - never an unscoped in() over foreign ids.
    const admissionScope = eqCalls(db, 'admissions').find(
      (c) => c.args?.[0] === 'account_id',
    );
    expect(admissionScope?.args?.[1]).toBe(ACCOUNT_ID);

    const convScopes = eqCalls(db, 'conversations');
    expect(convScopes).toContainEqual(
      expect.objectContaining({ args: ['account_id', ACCOUNT_ID] }),
    );
    expect(convScopes).toContainEqual(
      expect.objectContaining({ args: ['contact_id', CONTACT_ID] }),
    );

    const messageCalls = callsOf(db).filter((c) => c.table === 'messages');
    expect(messageCalls).toContainEqual(
      expect.objectContaining({
        method: 'eq',
        args: ['conversation_id', CONV_ID],
      }),
    );
    expect(messageCalls.some((c) => c.method === 'in')).toBe(false);
  });

  it('surfaces DB failures as generic errors (route maps to 500)', async () => {
    const db = makeDb({
      admissions: fail({ message: 'connection reset' }),
    });

    await expect(
      getStudentCommunications(db, ACCOUNT_ID, ADM_ID),
    ).rejects.toThrow('Failed to load admission');
  });
});

// ------------------------------------------------------------
// Write path - sendStudentMessage (requirements 7-11)
// ------------------------------------------------------------

describe('sendStudentMessage', () => {
  const textBody = { mode: 'text', text: 'Class starts at 6pm.' };

  it('validates empty/whitespace text and invalid IDs before any IO', async () => {
    const db = makeDb({});
    const io = async (body: unknown, admissionId: string = ADM_ID) =>
      sendStudentMessage(db, ACCOUNT_ID, USER_ID, admissionId, body);

    await expect(io({ mode: 'text', text: '   ' })).rejects.toThrow(
      CommunicationsValidationError,
    );
    await expect(io({ mode: 'text' })).rejects.toThrow(
      CommunicationsValidationError,
    );
    await expect(io(null)).rejects.toThrow(CommunicationsValidationError);
    await expect(io({ mode: 'image', media_url: 'x' })).rejects.toThrow(
      CommunicationsValidationError,
    );
    await expect(
      io({ mode: 'template' }),
    ).rejects.toThrow(CommunicationsValidationError);
    await expect(
      io(textBody, 'not-a-uuid'),
    ).rejects.toThrow(CommunicationsValidationError);

    // Nothing reached Supabase or Meta.
    expect(callsOf(db)).toHaveLength(0);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('sends via the shared core and returns the authoritative history', async () => {
    sendMock.mockResolvedValue({
      messageId: 'wm-1',
      whatsappMessageId: 'wamid-1',
    });

    const db = makeDb({
      // Send pass + authoritative-refresh pass.
      admissions: [ok(admissionRow()), ok(admissionRow())],
      conversations: [ok([{ id: CONV_ID }]), ok([{ id: CONV_ID }])],
      messages: ok([...historyRowsNewestFirst, persistedSentRow]),
    });

    const result = await sendStudentMessage(
      db,
      ACCOUNT_ID,
      USER_ID,
      ADM_ID,
      textBody,
    );

    expect(result.messageId).toBe('wm-1');
    expect(result.whatsappMessageId).toBe('wamid-1');
    expect(result.conversationId).toBe(CONV_ID);
    // Requirement 16: the response carries the just-persisted message
    // inside a fresh snapshot - no optimistic client-side guesswork.
    expect(result.snapshot.messages.map((m) => m.id)).toEqual([
      'm3',
      'm2',
      'm4',
    ]);

    // Exactly one delegated WhatsApp call, correctly addressed.
    expect(sendMock).toHaveBeenCalledTimes(1);
    const [, calledAccountId, calledParams] = sendMock.mock.calls[0];
    expect(calledAccountId).toBe(ACCOUNT_ID);
    expect(calledParams).toMatchObject({
      conversationId: CONV_ID,
      messageType: 'text',
      contentText: 'Class starts at 6pm.',
    });
  });

  it('passes template fields through to the core untouched', async () => {
    sendMock.mockResolvedValue({
      messageId: 'wm-2',
      whatsappMessageId: 'wamid-2',
    });
    const db = makeDb({
      admissions: [ok(admissionRow()), ok(admissionRow())],
      conversations: [ok([{ id: CONV_ID }]), ok([{ id: CONV_ID }])],
      messages: ok([persistedSentRow]),
    });

    await sendStudentMessage(db, ACCOUNT_ID, USER_ID, ADM_ID, {
      mode: 'template',
      template_name: 'fee_reminder',
      template_language: 'en_US',
      template_params: ['Asha'],
      template_message_params: { body: ['Asha'], headerText: 'Hi' },
      // Unknown fields are ignored, never forwarded.
      evil_field: { deep: true },
    });

    const [, , calledParams] = sendMock.mock.calls[0];
    expect(calledParams).toMatchObject({
      conversationId: CONV_ID,
      messageType: 'template',
      templateName: 'fee_reminder',
      templateLanguage: 'en_US',
      templateParams: ['Asha'],
      templateMessageParams: { body: ['Asha'], headerText: 'Hi' },
      contentText: null,
    });
    expect(JSON.stringify(calledParams)).not.toContain('evil_field');
  });

  it('find-or-creates the conversation with account + audit scoping', async () => {
    sendMock.mockResolvedValue({
      messageId: 'wm-3',
      whatsappMessageId: 'wamid-3',
    });
    const db = makeDb({
      admissions: [ok(admissionRow()), ok(admissionRow())],
      // 1st: find (none) → insert; then refresh find resolves it.
      conversations: [ok([]), ok({ id: 'new-conv' }), ok([{ id: 'new-conv' }])],
      messages: ok([persistedSentRow]),
    });

    const result = await sendStudentMessage(
      db,
      ACCOUNT_ID,
      USER_ID,
      ADM_ID,
      textBody,
    );

    expect(result.conversationId).toBe('new-conv');
    const insert = callsOf(db).find(
      (c) => c.table === 'conversations' && c.method === 'insert',
    );
    expect(insert?.args?.[0]).toEqual({
      account_id: ACCOUNT_ID,
      user_id: USER_ID,
      contact_id: CONTACT_ID,
    });
  });

  it('recovers from a create race by re-resolving the winning row', async () => {
    sendMock.mockResolvedValue({
      messageId: 'wm-4',
      whatsappMessageId: 'wamid-4',
    });
    const db = makeDb({
      admissions: [ok(admissionRow()), ok(admissionRow())],
      conversations: [
        ok([]), // initial find: none
        fail({
          code: '23505',
          message: 'duplicate key value violates unique constraint',
        }), // lost the insert race
        ok([{ id: 'raced' }]), // re-resolve inside find-or-create
        ok([{ id: 'raced' }]), // refresh pass
      ],
      messages: ok([persistedSentRow]),
    });

    const result = await sendStudentMessage(
      db,
      ACCOUNT_ID,
      USER_ID,
      ADM_ID,
      textBody,
    );

    expect(result.conversationId).toBe('raced');
    expect(
      callsOf(db).filter(
        (c) => c.table === 'conversations' && c.method === 'insert',
      ),
    ).toHaveLength(1); // one attempt, no duplicate creation
  });

  it('can never cross account boundaries when sending', async () => {
    // The admission exists in another account; the account-scoped
    // lookup finds nothing and the send core is never invoked.
    const db = makeDb({ admissions: ok(null) });

    await expect(
      sendStudentMessage(db, ACCOUNT_ID, USER_ID, OTHER_ADM_ID, textBody),
    ).rejects.toThrow(new CommunicationsNotFoundError('Admission not found'));

    const scoped = eqCalls(db, 'admissions').find(
      (c) => c.args?.[0] === 'account_id',
    );
    expect(scoped?.args?.[1]).toBe(ACCOUNT_ID);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('propagates messaging-layer failures untouched and skips the refresh', async () => {
    const metaFailure = new SendMessageError(
      'meta_error',
      'Meta API error: boom',
      502,
    );
    sendMock.mockRejectedValue(metaFailure);

    const db = makeDb({
      admissions: ok(admissionRow()),
      conversations: ok([{ id: CONV_ID }]),
    });

    const error: unknown = await sendStudentMessage(
      db,
      ACCOUNT_ID,
      USER_ID,
      ADM_ID,
      textBody,
    ).then(
      () => null,
      (err) => err,
    );

    expect(error).toBeInstanceOf(SendMessageError);
    expect((error as SendMessageError).status).toBe(502);
    expect((error as SendMessageError).code).toBe('meta_error');

    // One delegated call only - no duplicate WhatsApp API attempts -
    // and no authoritative refetch after a failed send.
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(callsOf(db).some((c) => c.table === 'messages')).toBe(false);
  });
});
