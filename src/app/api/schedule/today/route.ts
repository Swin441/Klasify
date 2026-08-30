import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  ScheduleValidationError,
  getTodaySchedule,
} from '@/lib/schedule/service'
import { todayLocalIsoDate } from '@/lib/admissions/ui'
import { validateClassDate } from '@/lib/schedule/validation'

interface RouteError {
  error: string
}

/**
 * GET /api/schedule/today - today's classes in chronological
 * (start-time) order for the account. The date is derived from the
 * server clock (local timezone), never from the client.
 *
 * Optional ?date= overrides the reference day (e.g. for the "this
 * week" view reusing the same endpoint) and is validated strictly.
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const search = new URL(request.url).searchParams
    const requested = search.get('date')
    const date = requested ? requested : todayLocalIsoDate()

    if (validateClassDate(date)) {
      return NextResponse.json({ error: 'date must be YYYY-MM-DD' } as RouteError, {
        status: 400,
      })
    }

    const classes = await getTodaySchedule(supabase, accountId, date)
    return NextResponse.json({ classes, date })
  } catch (error) {
    if (error instanceof ScheduleValidationError) {
      return NextResponse.json({ error: error.message } as RouteError, { status: 400 })
    }
    return toErrorResponse(error)
  }
}
