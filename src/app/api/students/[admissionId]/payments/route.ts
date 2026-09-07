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

    // Phase 2A Step 3: attach installment allocations for payment history
    // and receipts. Additive, backward-compatible field — the service's
    // listStudentPayments shape is untouched.
    const paymentIds = payments.map((payment) => payment.id)
    const allocationsByPayment = new Map<
      string,
      { installment_number: number; amount: number }[]
    >()
    if (paymentIds.length > 0) {
      const { data: allocationRows } = await supabase
        .from('payment_allocations')
        .select('payment_id, amount, fee_installments(installment_number)')
        .eq('account_id', accountId)
        .in('payment_id', paymentIds)
      for (const row of (allocationRows ?? []) as Array<{
        payment_id: string
        amount: number | string
        fee_installments:
          | { installment_number: number }
          | { installment_number: number }[]
          | null
      }>) {
        const embed = row.fee_installments
        const installmentNumber = Array.isArray(embed)
          ? embed[0]?.installment_number
          : embed?.installment_number
        if (installmentNumber === undefined || installmentNumber === null) continue
        const list = allocationsByPayment.get(row.payment_id) ?? []
        list.push({ installment_number: Number(installmentNumber), amount: Number(row.amount) })
        allocationsByPayment.set(row.payment_id, list)
      }
    }
    const paymentsWithAllocations = payments.map((payment) => ({
      ...payment,
      allocations: (allocationsByPayment.get(payment.id) ?? []).sort(
        (a, b) => a.installment_number - b.installment_number,
      ),
    }))
    return NextResponse.json({ payments: paymentsWithAllocations })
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