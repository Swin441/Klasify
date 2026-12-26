import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import {
  AiActionNotFoundError,
  getActionPlan,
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
  return toErrorResponse(error);
}

/**
 * GET /api/ai-actions/plans/[id] — fetch a single plan by id.
 *
 * Read tier: any authenticated account member. Foreign or unknown
 * ids return a uniform 404 with no information about other
 * accounts.
 */
export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json(
        { error: 'Action plan not found' } as RouteError,
        { status: 404 },
      );
    }
    const result = await getActionPlan(supabase, accountId, id);
    return NextResponse.json(result);
  } catch (error) {
    return handleError(error);
  }
}
