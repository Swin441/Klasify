import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  ScheduleNotFoundError,
  ScheduleValidationError,
  startAttendanceForClass,
} from '@/lib/schedule/service'
import { getScheduledClass } from '@/lib/schedule/service'

interface RouteContext {
  params: Promise<{ id: string }>
}

interface RouteError {
  error: string
}

function handleError(error: unknown): NextResponse {
  if (error instanceof ScheduleValidationError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 400 })
  }
  if (error instanceof ScheduleNotFoundError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 404 })
  }
  return toErrorResponse(error)
}

/**
 * POST /api/schedule/[id]/attendance - start (or resume) attendance
 * for a scheduled class.
 *
 * Links the class to the existing attendance_sessions row for its
 * batch+date (creating it only if needed). Idempotent: calling it again
 * returns the same session without duplicating the link. Marking
 * individual students still happens through the existing roster/save
 * attendance APIs.
 */
export async function POST(_request: Request, { params }: RouteContext) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const { id } = await params

    // Resolve the class first so a foreign/unknown id is a plain 404.
    await getScheduledClass(supabase, accountId, id)
    const result = await startAttendanceForClass(supabase, accountId, userId, id)
    return NextResponse.json(result)
  } catch (error) {
    return handleError(error)
  }
}
