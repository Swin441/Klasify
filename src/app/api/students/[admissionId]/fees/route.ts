import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  FeesNotFoundError,
  FeesValidationError,
  getStudentFeeSummary,
} from '@/lib/fees/service'

interface RouteContext {
  params: Promise<{ admissionId: string }>
}

interface RouteError {
  error: string
}

function handleError(error: unknown): NextResponse {
  if (error instanceof FeesValidationError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 400 })
  }
  if (error instanceof FeesNotFoundError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 404 })
  }
  return toErrorResponse(error)
}

/**
 * GET /api/students/[admissionId]/fees — authoritative fee summary
 * (total / paid / outstanding / payment count) for one student.
 *
 * The account is derived from the authenticated session, never the
 * URL; a foreign or unknown admission is indistinguishable from a
 * missing one (404). Minimum role matches attendance/payment routes.
 */
export async function GET(
  _request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { admissionId } = await params

    const summary = await getStudentFeeSummary(supabase, accountId, admissionId)
    return NextResponse.json({ summary })
  } catch (error) {
    return handleError(error)
  }
}