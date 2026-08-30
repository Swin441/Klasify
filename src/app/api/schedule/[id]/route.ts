import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  ScheduleNotFoundError,
  ScheduleValidationError,
  getScheduledClass,
  updateScheduledClass,
  type ScheduleClassPatch,
} from '@/lib/schedule/service'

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
 * GET /api/schedule/[id] - one scheduled class with batch/course
 * context. Foreign or unknown ids surface as a plain 404.
 *
 * PATCH /api/schedule/[id] - update fields or transition status. This
 * is the route used for cancellation too (status -> cancelled); no
 * DELETE endpoint exists because cancellation never destroys records.
 */
export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { id } = await params
    const scheduledClass = await getScheduledClass(supabase, accountId, id)
    return NextResponse.json({ scheduledClass })
  } catch (error) {
    return handleError(error)
  }
}

export async function PATCH(request: Request, { params }: RouteContext) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { id } = await params
    const body = (await request.json().catch(() => null)) as ScheduleClassPatch | null
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON' } as RouteError, { status: 400 })
    }
    const scheduledClass = await updateScheduledClass(supabase, accountId, id, body)
    return NextResponse.json({ scheduledClass })
  } catch (error) {
    return handleError(error)
  }
}
