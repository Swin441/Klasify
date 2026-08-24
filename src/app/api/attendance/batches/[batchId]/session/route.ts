import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  AttendanceNotFoundError,
  AttendanceValidationError,
  saveAttendance,
} from '@/lib/attendance/service'

interface RouteContext {
  params: Promise<{ batchId: string }>
}

interface RequestBody {
  date: string
  records: Array<{ admission_id: string; status: 'present' | 'absent' | 'late' }>
}

interface RouteError {
  error: string
}

function handleError(error: unknown): NextResponse {
  if (error instanceof AttendanceValidationError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 400 })
  }
  if (error instanceof AttendanceNotFoundError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 404 })
  }
  return toErrorResponse(error)
}

export async function POST(
  request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { batchId } = await params
    const body = (await request.json().catch(() => null)) as RequestBody | null

    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }

    const result = await saveAttendance(
      supabase,
      accountId,
      batchId,
      body.date,
      body.records,
    )
    return NextResponse.json({ sessionId: result.sessionId })
  } catch (error) {
    return handleError(error)
  }
}