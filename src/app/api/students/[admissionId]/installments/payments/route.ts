import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  InstallmentsConflictError,
  InstallmentsNotFoundError,
  InstallmentsValidationError,
  recordInstallmentPayment,
} from '@/lib/fees/installments-service';
import { evaluateFeeStateChanged } from '@/lib/smart-followups/triggers';
import { evaluateInstallmentRemindersOnPayment } from '@/lib/smart-followups/installment-cron';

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
    // after the accounting RPC committed. Automation failure is logged and
    // never breaks the response — the payment is authoritative.
    try {
      await evaluateFeeStateChanged(supabase, accountId, userId, admissionId);
    } catch (automationError) {
      console.error('[automations] fee evaluation failed:', automationError);
    }

    // Installment reminder re-evaluation (Phase 2B Step 5): after a
    // successful installment payment, re-evaluate each AFFECTED installment
    // against the account's installment_reminder rule. The evaluator reads
    // fresh post-payment state from the database (never stale request-body
    // values) and reuses the same pure evaluator + execution core as the
    // daily cron, so a same-day cron + payment event converge on the same
    // dedupe key. Failures here are logged and never roll back the payment.
    try {
      const affectedIds = (result.installments ?? []).map((i) => i.id);
      if (affectedIds.length > 0) {
        await evaluateInstallmentRemindersOnPayment(
          supabase,
          accountId,
          userId,
          admissionId,
          affectedIds,
        );
      }
    } catch (automationError) {
      console.error(
        '[automations] installment reminder evaluation failed:',
        automationError,
      );
    }

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return handleError(error);
  }
}