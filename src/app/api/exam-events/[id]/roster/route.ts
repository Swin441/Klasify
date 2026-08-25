import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  ExamsNotFoundError,
  ExamsValidationError,
  getExamRoster,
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
 * GET /api/exam-events/[id]/roster - the exam's batch students merged
 * with any existing results and subject marks (supports first entry
 * AND reopening/editing). Ownership is enforced server-side; a
 * foreign or unknown exam is a plain 404.
 */
export async function GET(
  _request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { id } = await params

    const roster = await getExamRoster(supabase, accountId, id)
    return NextResponse.json(roster)
  } catch (error) {
    return handleError(error)
  }
}