import { NextResponse } from 'next/server'

import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { SendMessageError } from '@/lib/whatsapp/send-message'
import {
  CommunicationsNotFoundError,
  CommunicationsValidationError,
  getStudentCommunications,
  sendStudentMessage,
} from '@/lib/communications/service'
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit'

interface RouteContext {
  params: Promise<{ admissionId: string }>
}

interface RouteError {
  error: string
}

function handleError(error: unknown): NextResponse {
  if (error instanceof CommunicationsValidationError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 400 })
  }
  if (error instanceof CommunicationsNotFoundError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 404 })
  }
  if (error instanceof SendMessageError) {
    // The send core owns Meta/DB failures with machine codes + HTTP
    // statuses — map them identically to /api/whatsapp/send.
    return NextResponse.json({ error: error.message } as RouteError, {
      status: error.status,
    })
  }
  return toErrorResponse(error)
}

/**
 * GET /api/students/[admissionId]/communications — authoritative
 * WhatsApp history for one student (contact context, conversation id,
 * newest-first messages).
 *
 * Read tier: any authenticated account member, mirroring the
 * `messages_select` RLS policy (migration 017). The account comes
 * from the session only; a foreign or unknown admission is a plain
 * 404 indistinguishable from a missing one.
 */
export async function GET(
  _request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { admissionId } = await params

    const snapshot = await getStudentCommunications(
      supabase,
      accountId,
      admissionId,
    )
    return NextResponse.json({ snapshot })
  } catch (error) {
    return handleError(error)
  }
}

/**
 * POST /api/students/[admissionId]/communications — send one message
 * to the student's WhatsApp thread.
 *
 * Body: { mode: 'text', text } or
 *       { mode: 'template', template_name, template_language?,
 *         template_params?, template_message_params? }.
 *
 * Write tier: requires the 'agent' role (the `messages_modify` RLS
 * tier), because the send core reaches Meta BEFORE persisting and a
 * real message cannot be un-sent by RLS alone — same rationale as
 * /api/whatsapp/send. Shares the per-user `send` rate budget with
 * the inbox composer since both deliver outbound WhatsApp messages.
 *
 * Returns 201 with the persisted message ids plus a fresh
 * authoritative snapshot so the UI never renders optimistic state.
 */
export async function POST(
  request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const limit = checkRateLimit(`send:${userId}`, RATE_LIMITS.send)
    if (!limit.success) {
      return rateLimitResponse(limit)
    }

    const { admissionId } = await params
    const body: unknown = await request.json().catch(() => null)

    const result = await sendStudentMessage(
      supabase,
      accountId,
      userId,
      admissionId,
      body,
    )

    return NextResponse.json(
      {
        success: true,
        message_id: result.messageId,
        whatsapp_message_id: result.whatsappMessageId,
        conversation_id: result.conversationId,
        snapshot: result.snapshot,
      },
      { status: 201 },
    )
  } catch (error) {
    console.error('Error in student communications POST:', error)
    return handleError(error)
  }
}
