import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  ScheduleValidationError,
  createRecurringSchedule,
  type RecurringScheduleInput,
} from '@/lib/schedule/service'

interface RouteError {
  error: string
}

/**
 * POST /api/schedule/recurring - expand a simple weekly recurring
 * timetable into individual scheduled class records for a bounded date
 * range.
 *
 * The server is authoritative for the generated count: it validates
 * the input, counts occurrences, enforces the hard cap, and only then
 * inserts. When the cap (or any other rule) would be exceeded it
 * throws ScheduleValidationError and NO records are created (no
 * partial expansion).
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const body = (await request.json().catch(() => null)) as RecurringScheduleInput | null
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON' } as RouteError, { status: 400 })
    }
    const result = await createRecurringSchedule(supabase, accountId, userId, body)
    return NextResponse.json(result, { status: 201 })
  } catch (error) {
    if (error instanceof ScheduleValidationError) {
      return NextResponse.json({ error: error.message } as RouteError, { status: 400 })
    }
    return toErrorResponse(error)
  }
}
