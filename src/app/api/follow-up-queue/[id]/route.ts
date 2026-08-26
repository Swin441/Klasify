import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  SmartFollowUpsConflictError,
  SmartFollowUpsNotFoundError,
  SmartFollowUpsValidationError,
  updateFollowUpStatus,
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
 * PATCH /api/follow-up-queue/[id] — staff action on a pending
 * follow-up.
 *
 * Body: { status: 'completed' | 'dismissed' }. Terminal states are
 * immutable (a second PATCH is a 409, not a silent no-op). Write tier:
 * requires the 'agent' role, matching the RLS agent-write convention;
 * the account comes from the session only and foreign or unknown ids
 * are a plain 404 indistinguishable from a missing one.
 */
export async function PATCH(
  request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const { id } = await params

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON' } as RouteError, {
        status: 400,
      })
    }

    const followUp = await updateFollowUpStatus(
      supabase,
      accountId,
      userId,
      id,
      (body as Record<string, unknown>)['status'],
    )

    return NextResponse.json({ followUp })
  } catch (error) {
    return handleError(error)
  }
}
