import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  ExamsNotFoundError,
  ExamsValidationError,
  getExamDetail,
} from '@/lib/exams/service'

interface RouteContext {
  params: Promise<{ id: string }>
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
 * GET /api/exam-events/[id] - exam details + subjects (batch context
 * embedded). Account derived from the session; foreign exams are a
 * plain 404.
 */
export async function GET(
  _request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { id } = await params

    const exam = await getExamDetail(supabase, accountId, id)
    return NextResponse.json({ exam })
  } catch (error) {
    return handleError(error)
  }
}
