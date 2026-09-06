import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  InstallmentsConflictError,
  InstallmentsNotFoundError,
  InstallmentsValidationError,
  recordInstallmentPayment,
} from '@/lib/fees/installments-service';
import { evaluateFeeStateChanged } from '@/lib/smart-followups/triggers';

interface RouteContext {
  params: Promise<{ admissionId: string }>;
}

interface RouteError {
  error: string;
}

function handleError(error: unknown): NextResponse {
  if (error instanceof InstallmentsValidationError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 400 });
  }
  if (error instanceof InstallmentsNotFoundError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 404 });
  }
  if (error instanceof InstallmentsConflictError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 409 });
  }
  return toErrorResponse(error);
}

/**
 * POST /api/students/[admissionId]/installments/payments — record
 * an installment-aware payment atomically.
 *
 * Body: {
 *   amount,
 *   payment_method,
 *   payment_date,
 *   reference_number?,
 *   notes?,
 *   allocations: [{ installment_id, amount }, ...]
 * }
 *
 * The entire operation (payment + allocations + balance updates) is
 * committed atomically by the record_installment_payment() RPC.
 */
export async function POST(
  request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');
    const { admissionId } = await params;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'Invalid JSON' } as RouteError,
        { status: 400 },
      );
    }

    const result = await recordInstallmentPayment(
      supabase,
      accountId,
      admissionId,
      body,
    );

    // Smart follow-ups (Phase 10): evaluate the outstanding state ONLY
    // after the payment succeeded. Failures are logged and never break
    // the response.
    try {
      await evaluateFeeStateChanged(supabase, accountId, userId, admissionId);
    } catch (automationError) {
      console.error('[automations] fee evaluation failed:', automationError);
    }

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return handleError(error);
  }
}