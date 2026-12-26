import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import {
  AiActionConflictError,
  AiActionNotFoundError,
  cancelActionPlan,
} from '@/lib/ai-actions/service';
import { isValidUuid } from '@/lib/deals/validation';

interface RouteContext {
  params: Promise<{ id: string }>;
}

interface RouteError {
  error: string;
}

function handleError(error: unknown): NextResponse {
  if (error instanceof AiActionNotFoundError) {
    return NextResponse.json({ error: error.message } as RouteError, {
      status: 404,
    });
  }
  if (error instanceof AiActionConflictError) {
    return NextResponse.json({ error: error.message } as RouteError, {
      status: 409,
    });
  }
  return toErrorResponse(error);
}

/**
 * POST /api/ai-actions/plans/[id]/cancel — withdraw a pending plan.
 *
 * Read tier: any authenticated account member (matches the create
 * tier). Cancellation is a no-op for plans already executing or
 * completed (409). Foreign or unknown ids are 404.
 */
export async function POST(_request: Request, { params }: RouteContext) {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json(
        { error: 'Action plan not found' } as RouteError,
        { status: 404 },
      );
    }
    const result = await cancelActionPlan(supabase, accountId, id);
    return NextResponse.json(result);
  } catch (error) {
    return handleError(error);
  }
}
