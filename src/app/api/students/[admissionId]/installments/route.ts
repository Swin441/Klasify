import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  createInstallmentPlan,
  getInstallmentPlan,
  InstallmentsConflictError,
  InstallmentsNotFoundError,
  InstallmentsValidationError,
  suggestInstallmentAllocation,
} from '@/lib/fees/installments-service';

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
 * GET /api/students/[admissionId]/installments — retrieve the
 * installment plan for one student, including installment balances
 * and unallocated paid amount.
 *
 * Optional query param: ?suggest=<amount> returns a FIFO allocation
 * suggestion (UI convenience only — not accounting truth).
 */
export async function GET(
  request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await requireRole('agent');
    const { admissionId } = await params;

    const plan = await getInstallmentPlan(supabase, accountId, admissionId);

    // Check for allocation suggestion request
    const url = new URL(request.url);
    const suggestParam = url.searchParams.get('suggest');
    if (suggestParam) {
      const amount = Number(suggestParam);
      if (Number.isFinite(amount) && amount > 0) {
        const suggestion = await suggestInstallmentAllocation(
          supabase,
          accountId,
          admissionId,
          amount,
        );
        return NextResponse.json({ plan, suggestion });
      }
    }

    return NextResponse.json({ plan });
  } catch (error) {
    return handleError(error);
  }
}

/**
 * POST /api/students/[admissionId]/installments — create an
 * installment plan for one student.
 *
 * Body: { installments: [{ installment_number, amount, due_date }, ...] }
 *
 * The sum of installment amounts must equal the admission total_fee.
 */
export async function POST(
  request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await requireRole('agent');
    const { admissionId } = await params;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'Invalid JSON' } as RouteError,
        { status: 400 },
      );
    }

    const plan = await createInstallmentPlan(
      supabase,
      accountId,
      admissionId,
      body,
    );

    return NextResponse.json({ plan }, { status: 201 });
  } catch (error) {
    return handleError(error);
  }
}