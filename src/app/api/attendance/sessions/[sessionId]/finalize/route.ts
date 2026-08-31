import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  AttendanceAutomationNotFoundError,
  AttendanceAutomationValidationError,
  finalizeAttendanceSession,
} from '@/lib/attendance-automation/service'

interface RouteContext {
  params: Promise<{ sessionId: string }>
}

interface RouteError {
  error: string
}

function handleError(error: unknown): NextResponse {
  if (error instanceof AttendanceAutomationValidationError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 400 })
  }
  if (error instanceof AttendanceAutomationNotFoundError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 404 })
  }
  return toErrorResponse(error)
}

/**
 * POST /api/attendance/sessions/[sessionId]/finalize - mark a session
 * finalised (authoritative completion point). Idempotent: a second
 * call returns `already_finalized` and changes nothing.
 *
 * Body: `{ fillPendingPresent?: boolean }` - when true, roster
 * students with no record (the pending queue) are confirmed present in
 * one call. Corrections afterwards keep using the existing manual
 * save endpoint.
 */
export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const { sessionId } = await params
    const body = (await request.json().catch(() => null)) as {
      fillPendingPresent?: boolean
    } | null
    if (body && typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON' } as RouteError, { status: 400 })
    }
    const result = await finalizeAttendanceSession(supabase, accountId, userId, sessionId, {
      fillPendingPresent: body?.fillPendingPresent === true,
    })
    return NextResponse.json(result)
  } catch (error) {
    return handleError(error)
  }
}