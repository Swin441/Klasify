// ============================================================
// Student communications validation — pure, unit-testable, no I/O.
//
// Validates the request bodies accepted by
// /api/students/[admissionId]/communications before anything
// touches Supabase or the WhatsApp send core:
//
//   mode        'text' | 'template' (mirrors VALID_MESSAGE_TYPES
//               that the send core accepts for staff sends)
//   text        non-empty after trim, <= 4096 chars (Meta's text
//               message cap — the same ceiling the composer uses)
//   template    template_name required; optional language,
//               positional template_params[] and structured
//               template_message_params { body[], headerText,
//               buttonParams } — exactly the shapes the inbox
//               composer posts to /api/whatsapp/send today
//
// Every validator returns `null` when the value is valid, or a
// human-readable error string — same convention as
// src/lib/attendance|fees/validation.ts. It reuses the UUID helper
// from src/lib/deals/validation. Deeper template semantics
// (approved status, variable counts) stay owned by the send core's
// resolveTemplateRow — we only gate obvious bad requests here.
// ============================================================

import { isValidUuid } from '../deals/validation'

// ------------------------------------------------------------
// Modes — mirror the send-core's staff-sendable message types.
// ------------------------------------------------------------

export const COMMUNICATION_MODES = ['text', 'template'] as const;

export type CommunicationMode = (typeof COMMUNICATION_MODES)[number];

/** Read-only list of accepted modes, for tests and UIs. */
export const COMMUNICATION_MODES_LIST: readonly CommunicationMode[] =
  COMMUNICATION_MODES;

export function isCommunicationMode(value: unknown): value is CommunicationMode {
  return (
    typeof value === 'string' &&
    (COMMUNICATION_MODES_LIST as readonly string[]).includes(value)
  );
}

// ------------------------------------------------------------
// Field limits — real system constraints, not invented ones.
// ------------------------------------------------------------

/** WhatsApp caps a plain text message at 4096 characters. */
export const TEXT_MESSAGE_MAX = 4096;

/** Sanity cap on template names (Meta allows far less; rows are synced). */
export const TEMPLATE_NAME_MAX = 512;

/**
 * Positional body params are bounded by the template itself; 25 is
 * Meta's documented upper bound per template body.
 */
export const TEMPLATE_BODY_PARAMS_MAX = 25;

/**
 * Validate an admission ID. Returns `null` when the value is a valid
 * UUID, otherwise a short error message.
 */
export function validateCommunicationAdmissionId(value: unknown): string | null {
  if (!isValidUuid(value)) return 'admission ID is required';
  return null;
}

/**
 * Validate the requested communication mode ('text' | 'template').
 */
export function validateCommunicationMode(value: unknown): string | null {
  if (!isCommunicationMode(value)) {
    return "mode must be either 'text' or 'template'";
  }
  return null;
}

/**
 * Validate outbound text content.
 *
 * Rules:
 *   - must be a string when present,
 *   - required unless `required=false` (template mode has no text),
 *   - may not be empty/whitespace-only once trimmed,
 *   - at most TEXT_MESSAGE_MAX characters (Meta's hard limit).
 */
export function validateMessageText(value: unknown, required = true): string | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) {
    return required ? 'message text is required' : null;
  }
  if (typeof value !== 'string') {
    return 'message text must be a string';
  }
  if (value.length > TEXT_MESSAGE_MAX) {
    return `message text must be at most ${TEXT_MESSAGE_MAX} characters`;
  }
  return null;
}

function validateTemplateBodyParams(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    return 'template_message_params must be an object';
  }
  const params = value as Record<string, unknown>;
  if (
    params['body'] != null &&
    (!Array.isArray(params['body']) ||
      params['body'].some((entry) => typeof entry !== 'string'))
  ) {
    return 'template_message_params.body must be an array of strings';
  }
  if (
    Array.isArray(params['body']) &&
    params['body'].length > TEMPLATE_BODY_PARAMS_MAX
  ) {
    return `template_message_params.body must have at most ${TEMPLATE_BODY_PARAMS_MAX} entries`;
  }
  if (params['headerText'] != null && typeof params['headerText'] !== 'string') {
    return 'template_message_params.headerText must be a string';
  }
  if (params['buttonParams'] != null) {
    if (
      typeof params['buttonParams'] !== 'object' ||
      Array.isArray(params['buttonParams'])
    ) {
      return 'template_message_params.buttonParams must be an object';
    }
    const buttons = params['buttonParams'] as Record<string, unknown>;
    for (const [key, entry] of Object.entries(buttons)) {
      if (Number.isNaN(Number(key))) {
        return 'template_message_params.buttonParams keys must be button indexes';
      }
      if (typeof entry !== 'string') {
        return 'template_message_params.buttonParams values must be strings';
      }
    }
  }
  return null;
}

function validateTemplateParamsList(value: unknown): string | null {
  if (value == null) return null;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    return 'template_params must be an array of strings';
  }
  if (value.length > TEMPLATE_BODY_PARAMS_MAX) {
    return `template_params must have at most ${TEMPLATE_BODY_PARAMS_MAX} entries`;
  }
  return null;
}

/**
 * Validate everything a template send carries. Mirrors the payload
 * the inbox composer / contact detail view post to
 * /api/whatsapp/send so both entry points accept identical shapes.
 */
export function validateTemplatePayload(parts: {
  template_name?: unknown;
  template_language?: unknown;
  template_params?: unknown;
  template_message_params?: unknown;
}): string | null {
  const name = parts.template_name;
  if (typeof name !== 'string' || name.trim() === '') {
    return 'template_name is required for template messages';
  }
  if (name.trim().length > TEMPLATE_NAME_MAX) {
    return `template_name must be at most ${TEMPLATE_NAME_MAX} characters`;
  }
  if (
    parts.template_language != null &&
    typeof parts.template_language !== 'string'
  ) {
    return 'template_language must be a string';
  }
  const listError = validateTemplateParamsList(parts.template_params);
  if (listError) return listError;
  return validateTemplateBodyParams(parts.template_message_params);
}

/**
 * Validate a full POST body for the student communications endpoint.
 *
 * Returns `null` when the body is a valid send request, otherwise the
 * first human-readable error. Unknown extra fields are ignored (the
 * service forwards only what the send core understands).
 */
export function validateSendMessageBody(body: unknown): string | null {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return 'request body must be a JSON object';
  }
  const record = body as Record<string, unknown>;
  const modeError = validateCommunicationMode(record['mode']);
  if (modeError) return modeError;

  if (record['mode'] === 'text') {
    // A whitespace-only text is as useless as a missing one.
    if (typeof record['text'] !== 'string' || record['text'].trim() === '') {
      return 'message text is required';
    }
    return validateMessageText(record['text']);
  }

  return validateTemplatePayload({
    template_name: record['template_name'],
    template_language: record['template_language'],
    template_params: record['template_params'],
    template_message_params: record['template_message_params'],
  });
}
