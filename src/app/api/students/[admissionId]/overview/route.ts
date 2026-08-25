import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  OverviewNotFoundError,
  OverviewValidationError,
  getStudentOverview,
} from '@/lib/students/overview'

interface RouteContext {
  params: Promise<{ admissionId: string }>
}

interface RouteError {
  error: string
}

function handleError(error: unknown): NextResponse {
  if (error instanceof OverviewValidationError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 400 })
  }
  if (error instanceof OverviewNotFoundError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 404 })
  }
  return toErrorResponse(error)
}

/**
 * GET /api/students/[admissionId]/overview — the single aggregated
 * Student 360° snapshot for one student.
 *
 * Reuses the existing account-scoped services (admissions, attendance,
 * fees, exams) under one endpoint so the dashboard does not fan out to
 * five calls. The account is derived from the authenticated session —
 * never the URL — and a foreign or unknown admission is
 * indistinguishable from a missing one (plain 404). Minimum role
 * matches the other student routes.
 */
export async function GET(
  _request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { admissionId } = await params

    const overview = await getStudentOverview(supabase, accountId, admissionId)
    return NextResponse.json({ overview })
  } catch (error) {
    return handleError(error)
  }
}