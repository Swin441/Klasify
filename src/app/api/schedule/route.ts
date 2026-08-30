import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  ScheduleNotFoundError,
  ScheduleValidationError,
  createScheduledClass,
  listSchedule,
  type ScheduleClassInput,
  type ScheduleFilters,
} from '@/lib/schedule/service'
import { validateClassDate } from '@/lib/schedule/validation'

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
 * GET /api/schedule - account-scoped list of scheduled classes,
 * oldest-first. Optional filters: ?date, ?from, ?to, ?batchId, ?status.
 *
 * POST /api/schedule - create a single scheduled class (201).
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const search = new URL(request.url).searchParams

    const filters: ScheduleFilters = {}
    const date = search.get('date')
    const from = search.get('from')
    const to = search.get('to')
    const batchId = search.get('batchId')
    const status = search.get('status')

    if (date) filters.date = date
    if (from) filters.from = from
    if (to) filters.to = to
    if (batchId) filters.batchId = batchId
    if (status) filters.status = status as ScheduleFilters['status']

    // Keep the date filters honest at the boundary (the service relies
    // on them being well-formed for safe comparisons).
    if (date && validateClassDate(date)) {
      return NextResponse.json({ error: 'date must be YYYY-MM-DD' } as RouteError, {
        status: 400,
      })
    }
    if (from && validateClassDate(from)) {
      return NextResponse.json({ error: 'from must be YYYY-MM-DD' } as RouteError, {
        status: 400,
      })
    }
    if (to && validateClassDate(to)) {
      return NextResponse.json({ error: 'to must be YYYY-MM-DD' } as RouteError, {
        status: 400,
      })
    }

    const classes = await listSchedule(supabase, accountId, filters)
    return NextResponse.json({ classes })
  } catch (error) {
    return handleError(error)
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const body = (await request.json().catch(() => null)) as ScheduleClassInput | null
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON' } as RouteError, { status: 400 })
    }
    const scheduledClass = await createScheduledClass(supabase, accountId, userId, body)
    return NextResponse.json({ scheduledClass }, { status: 201 })
  } catch (error) {
    return handleError(error)
  }
}
