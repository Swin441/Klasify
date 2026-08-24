import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import {
  AttendanceNotFoundError,
  AttendanceValidationError,
  getRosterWithAttendance,
} from '@/lib/attendance/service'

interface RouteContext {
  params: Promise<{ batchId: string }>
}

function handleError(error: unknown) {
  if (error instanceof AttendanceValidationError) {
    return NextResponse.json({ error: error.message }, { status: 400 })
  }
  if (error instanceof AttendanceNotFoundError) {
    return NextResponse.json({ error: error.message }, { status: 404 })
  }
  return toErrorResponse(error)
}

export async function GET(
  request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { batchId } = await params
    const search = new URL(request.url).searchParams
    const date = search.get('date')

    const { session, roster } = await getRosterWithAttendance(
      supabase,
      accountId,
      batchId,
      date ?? '',
    )
    return NextResponse.json({ session, roster })
  } catch (error) {
    return handleError(error)
  }
}