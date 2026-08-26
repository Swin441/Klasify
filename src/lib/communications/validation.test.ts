// ============================================================
// Unit tests for src/lib/communications/validation.ts.
//
// Pure validators — no mocks, no I/O; mirrors
// attendance/fees/exams validation.test.ts conventions.
// ============================================================

import { describe, expect, it } from 'vitest';

import {
  COMMUNICATION_MODES_LIST,
  TEMPLATE_BODY_PARAMS_MAX,
  TEXT_MESSAGE_MAX,
  isCommunicationMode,
  validateCommunicationAdmissionId,
  validateCommunicationMode,
  validateMessageText,
  validateSendMessageBody,
  validateTemplatePayload,
} from './validation';

const ADM_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddd01';

describe('validateCommunicationAdmissionId', () => {
  it('accepts a UUID-shaped admission id', () => {
    expect(validateCommunicationAdmissionId(ADM_ID)).toBeNull();
  });

  it('rejects non-UUID strings, numbers and nullish values', () => {
    expect(validateCommunicationAdmissionId('not-a-uuid')).toBe(
      'admission ID is required',
    );
    expect(validateCommunicationAdmissionId('123')).toBe(
      'admission ID is required',
    );
    expect(validateCommunicationAdmissionId(42)).toBe(
      'admission ID is required',
    );
    expect(validateCommunicationAdmissionId(null)).toBe(
      'admission ID is required',
    );
    expect(validateCommunicationAdmissionId(undefined)).toBe(
      'admission ID is required',
    );
  });
});

describe('validateCommunicationMode / isCommunicationMode', () => {
  it('accepts exactly text and template', () => {
    expect(COMMUNICATION_MODES_LIST).toEqual(['text', 'template']);
    expect(validateCommunicationMode('text')).toBeNull();
    expect(validateCommunicationMode('template')).toBeNull();
    expect(isCommunicationMode('text')).toBe(true);
    expect(isCommunicationMode('interactive')).toBe(false);
  });

  it('rejects anything else', () => {
    for (const bad of ['media', '', 'TEXT', null, undefined, 7, {}]) {
      expect(validateCommunicationMode(bad)).toBe(
        "mode must be either 'text' or 'template'",
      );
    }
  });
});

describe('validateMessageText', () => {
  it('rejects missing, empty and whitespace-only text when required', () => {
    expect(validateMessageText(undefined)).toBe('message text is required');
    expect(validateMessageText(null)).toBe('message text is required');
    expect(validateMessageText('   ')).toBe('message text is required');
    expect(validateMessageText('')).toBe('message text is required');
  });

  it('allows missing text when not required', () => {
    expect(validateMessageText(null, false)).toBeNull();
    expect(validateMessageText('   ', false)).toBeNull();
  });

  it('enforces the string type', () => {
    expect(validateMessageText(1234)).toBe('message text must be a string');
  });

  it('enforces the WhatsApp 4096-character ceiling inclusively', () => {
    expect(validateMessageText('a'.repeat(TEXT_MESSAGE_MAX))).toBeNull();
    expect(validateMessageText('a'.repeat(TEXT_MESSAGE_MAX + 1))).toBe(
      `message text must be at most ${TEXT_MESSAGE_MAX} characters`,
    );
  });
});

describe('validateTemplatePayload', () => {
  it('requires a template name', () => {
    expect(validateTemplatePayload({})).toBe(
      'template_name is required for template messages',
    );
    expect(validateTemplatePayload({ template_name: '   ' })).toBe(
      'template_name is required for template messages',
    );
    expect(validateTemplatePayload({ template_name: 9 })).toBe(
      'template_name is required for template messages',
    );
  });

  it('accepts a plain named template with no params', () => {
    expect(validateTemplatePayload({ template_name: 'order_update' })).toBeNull();
  });

  it('accepts language plus positional and structured params', () => {
    expect(
      validateTemplatePayload({
        template_name: 'order_update',
        template_language: 'en_US',
        template_params: ['Acme', '#1234'],
        template_message_params: {
          body: ['Acme', '#1234'],
          headerText: 'Hi',
          buttonParams: { 0: 'https://x.dev/r', 1: '+911234567890' },
        },
      }),
    ).toBeNull();
  });

  it('rejects wrong-typed optional fields', () => {
    expect(
      validateTemplatePayload({
        template_name: 't',
        template_language: 5,
      }),
    ).toBe('template_language must be a string');
    expect(
      validateTemplatePayload({ template_name: 't', template_params: 'x' }),
    ).toBe('template_params must be an array of strings');
    expect(
      validateTemplatePayload({
        template_name: 't',
        template_params: ['ok', 3],
      }),
    ).toBe('template_params must be an array of strings');
  });

  it('bounds param list lengths', () => {
    const tooMany = new Array(TEMPLATE_BODY_PARAMS_MAX + 1).fill('x');
    expect(
      validateTemplatePayload({ template_name: 't', template_params: tooMany }),
    ).toBe(
      `template_params must have at most ${TEMPLATE_BODY_PARAMS_MAX} entries`,
    );
    expect(
      validateTemplatePayload({
        template_name: 't',
        template_message_params: { body: tooMany },
      }),
    ).toBe(
      `template_message_params.body must have at most ${TEMPLATE_BODY_PARAMS_MAX} entries`,
    );
  });

  it('validates structured message param shapes', () => {
    expect(
      validateTemplatePayload({
        template_name: 't',
        template_message_params: 'body-only',
      }),
    ).toBe('template_message_params must be an object');
    expect(
      validateTemplatePayload({
        template_name: 't',
        template_message_params: { body: ['ok', 4] },
      }),
    ).toBe('template_message_params.body must be an array of strings');
    expect(
      validateTemplatePayload({
        template_name: 't',
        template_message_params: { headerText: 12 },
      }),
    ).toBe('template_message_params.headerText must be a string');
    expect(
      validateTemplatePayload({
        template_name: 't',
        template_message_params: { buttonParams: [] },
      }),
    ).toBe('template_message_params.buttonParams must be an object');
    expect(
      validateTemplatePayload({
        template_name: 't',
        template_message_params: { buttonParams: { zero: 'x' } },
      }),
    ).toBe('template_message_params.buttonParams keys must be button indexes');
    expect(
      validateTemplatePayload({
        template_name: 't',
        template_message_params: { buttonParams: { 0: 5 } },
      }),
    ).toBe('template_message_params.buttonParams values must be strings');
  });
});

describe('validateSendMessageBody', () => {
  it('rejects non-object bodies', () => {
    const expected = 'request body must be a JSON object';
    expect(validateSendMessageBody(null)).toBe(expected);
    expect(validateSendMessageBody(undefined)).toBe(expected);
    expect(validateSendMessageBody([1, 2])).toBe(expected);
    expect(validateSendMessageBody('mode=text')).toBe(expected);
  });

  it('requires a valid mode first', () => {
    expect(validateSendMessageBody({})).toBe(
      "mode must be either 'text' or 'template'",
    );
    expect(validateSendMessageBody({ mode: 'image' })).toBe(
      "mode must be either 'text' or 'template'",
    );
  });

  it('rejects empty or whitespace-only text sends', () => {
    expect(validateSendMessageBody({ mode: 'text', text: '   ' })).toBe(
      'message text is required',
    );
    expect(validateSendMessageBody({ mode: 'text' })).toBe(
      'message text is required',
    );
  });

  it('rejects oversized text sends', () => {
    expect(
      validateSendMessageBody({ mode: 'text', text: 'a'.repeat(4097) }),
    ).toBe(`message text must be at most ${TEXT_MESSAGE_MAX} characters`);
  });

  it('accepts a valid text body', () => {
    expect(
      validateSendMessageBody({ mode: 'text', text: '  Hi, class at 6pm  ' }),
    ).toBeNull();
  });

  it('routes template bodies through the template rules', () => {
    expect(validateSendMessageBody({ mode: 'template' })).toBe(
      'template_name is required for template messages',
    );
    expect(
      validateSendMessageBody({
        mode: 'template',
        template_name: 'fee_reminder',
        template_language: 'en_US',
        template_message_params: { body: ['Asha', '₹2,000'] },
      }),
    ).toBeNull();
  });
});
