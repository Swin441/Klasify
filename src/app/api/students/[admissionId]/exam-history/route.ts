import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  ExamsNotFoundError,
  ExamsValidationError,
  getStudentExamHistory,
} from '@/lib/exams/service'

interface RouteContext {
  params: Promise<{ admissionId: string }>
}

interface RouteError {
  error: string
}

function handleError(error: unknown): NextResponse {
  if (error instanceof ExamsValidationError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 400 })
  }
  if (error instanceof ExamsNotFoundError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 404 })
  }
  return toErrorResponse(error)
}

/**
 * GET /api/students/[admissionId]/exam-history - newest-first exam
 * history for one student (name, date, batch context, totals,
 * percentage, absent state). Account derived from the session; a
 * foreign or unknown admission is a plain 404.
 */
export async function GET(
  _request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { admissionId } = await params

    const history = await getStudentExamHistory(
      supabase,
      accountId,
      admissionId,
    )
    return NextResponse.json({ history })
  } catch (error) {
    return handleError(error)
  }
}
