import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { runAttendanceCronStep } from '@/lib/attendance-automation/service'

/**
 * One bounded, idempotent pass of the automated attendance loop.
 *
 *   1. prepare attendance sessions for classes whose request delay
 *      has elapsed (create/reuse exactly one session per class),
 *   2. send the WhatsApp attendance request to each admitted student
 *      exactly once (attendance_requests UNIQUE(account, class,
 *      student) is the database-level dedupe boundary).
 *
 * Meant to be hit on a schedule (Vercel Cron / external pinger) with
 * an `x-cron-secret` header matching `ATTENDANCE_CRON_SECRET`
 * (falls back to `AUTOMATION_CRON_SECRET`). Safe to run repeatedly or
 * concurrently — every write is idempotent and cancelled classes never
 * trigger anything.
 *
 * Deployment: point a cron handler at
 *   GET {app}/api/attendance/cron
 *   header: x-cron-secret: <ATTENDANCE_CRON_SECRET>
 * every few minutes (the pass itself is bounded to a small batch).
 */
export async function GET(request: Request) {
  const expected = process.env.ATTENDANCE_CRON_SECRET || process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const supplied = request.headers.get('x-cron-secret') ?? ''
  const suppliedBuf = Buffer.from(supplied)
  const expectedBuf = Buffer.from(expected)
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const result = await runAttendanceCronStep(supabaseAdmin())
    return NextResponse.json(result)
  } catch (error) {
    console.error('[attendance-cron] step failed:', error)
    return NextResponse.json(
      { error: 'attendance cron step failed' },
      { status: 500 },
    )
  }
}