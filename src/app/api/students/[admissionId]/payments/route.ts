import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  FeesConflictError,
  FeesNotFoundError,
  FeesValidationError,
  listStudentPayments,
  recordPayment,
  type RecordPaymentInput,
} from '@/lib/fees/service'
// Phase 10: automation evaluation runs AFTER the authoritative write.
import { evaluateFeeStateChanged } from '@/lib/smart-followups/triggers'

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
  if (error instanceof FeesConflictError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 409 })
  }
  return toErrorResponse(error)
}

/**
 * GET /api/students/[admissionId]/payments — newest-first payment
 * history for one student. Account derived from the session; foreign
 * or unknown admissions are a plain 404.
 */
export async function GET(
  _request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { admissionId } = await params

    const payments = await listStudentPayments(supabase, accountId, admissionId)
    return NextResponse.json({ payments })
  } catch (error) {
    return handleError(error)
  }
}

/**
 * POST /api/students/[admissionId]/payments — record one payment.
 *
 * Body: { amount, payment_date, payment_method, reference_number?,
 * notes? }. The service validates, re-verifies ownership and lets the
 * atomic record_student_payment RPC enforce the overpayment rule;
 * the response carries the created receipt plus the refreshed
 * authoritative summary. Creation returns 201 per repo convention.
 */
export async function POST(
  request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const { admissionId } = await params

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'Invalid JSON' } as RouteError,
        { status: 400 },
      )
    }

    const result = await recordPayment(
      supabase,
      accountId,
      admissionId,
      body as RecordPaymentInput,
    )

    // Smart follow-ups (Phase 10): evaluate the outstanding state ONLY
    // after the payment succeeded — never on GET/read operations.
    // Failures are logged and never break the response.
    try {
      await evaluateFeeStateChanged(supabase, accountId, userId, admissionId)
    } catch (automationError) {
      console.error('[automations] fee evaluation failed:', automationError)
    }

    return NextResponse.json(result, { status: 201 })
  } catch (error) {
    return handleError(error)
  }
}