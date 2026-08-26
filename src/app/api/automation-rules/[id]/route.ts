import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  SmartFollowUpsConflictError,
  SmartFollowUpsNotFoundError,
  SmartFollowUpsValidationError,
  updateAutomationRule,
} from '@/lib/smart-followups/service'

interface RouteContext {
  params: Promise<{ id: string }>
}

interface RouteError {
  error: string
}

function handleError(error: unknown): NextResponse {
  if (error instanceof SmartFollowUpsValidationError) {
    return NextResponse.json({ error: error.message } as RouteError, {
      status: 400,
    })
  }
  if (error instanceof SmartFollowUpsNotFoundError) {
    return NextResponse.json({ error: error.message } as RouteError, {
      status: 404,
    })
  }
  if (error instanceof SmartFollowUpsConflictError) {
    return NextResponse.json({ error: error.message } as RouteError, {
      status: 409,
    })
  }
  return toErrorResponse(error)
}

/**
 * PATCH /api/automation-rules/[id] — toggle a rule, rename it, set
 * the low-attendance threshold or attach/detach a WhatsApp template.
 *
 * Body: { enabled?, name?, threshold?, template_id? } (all optional;
 * threshold/template_id accept null to clear).
 *
 * Write tier: requires the 'agent' role — automation configuration
 * changes what staff sends on students' behalf, matching the RLS
 * agent-write convention of every coaching table. The account comes
 * from the session only; foreign or unknown rule ids are a plain 404.
 */
export async function PATCH(
  request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { id } = await params

    const body = await request.json().catch(() => null)
    const rule = await updateAutomationRule(supabase, accountId, id, body)

    return NextResponse.json({ rule })
  } catch (error) {
    return handleError(error)
  }
}
