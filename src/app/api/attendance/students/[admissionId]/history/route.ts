import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { isValidUuid } from '@/lib/deals/validation'
import {
  AttendanceNotFoundError,
  getStudentHistory,
} from '@/lib/attendance/service'

interface RouteContext {
  params: Promise<{ admissionId: string }>
}

interface RouteError {
  error: string
}

function handleError(error: unknown): NextResponse {
  if (error instanceof AttendanceNotFoundError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 404 })
  }
  return toErrorResponse(error)
}

export async function GET(
  _request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { admissionId } = await params

    if (!isValidUuid(admissionId)) {
      return NextResponse.json({ error: 'admissionId must be a valid UUID' }, { status: 400 })
    }

    const history = await getStudentHistory(supabase, accountId, admissionId)
    return NextResponse.json({ history })
  } catch (error) {
    return handleError(error)
  }
}