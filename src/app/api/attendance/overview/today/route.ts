import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { getTodayAttendanceOverview } from '@/lib/attendance-automation/service'

/**
 * GET /api/attendance/overview/today - today's scheduled classes with
 * their attendance session state and present/absent/late/pending
 * counts, for the Attendance operations screen. Account-scoped; reads
 * only (no mutation).
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const items = await getTodayAttendanceOverview(supabase, accountId)
    return NextResponse.json({ items })
  } catch (error) {
    return toErrorResponse(error)
  }
}