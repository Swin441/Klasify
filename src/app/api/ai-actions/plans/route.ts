import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';
import {
  AiActionValidationError,
  createActionPlan,
  listActionPlans,
} from '@/lib/ai-actions/service';

interface RouteError {
  error: string;
}

/**
 * GET /api/ai-actions/plans — list the account's recent action
 * plans. Read tier: any authenticated account member.
 *
 * Optional query params:
 *   ?limit=1..50  (default 20)
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const search = new URL(request.url).searchParams;
    const limitParam = search.get('limit');
    const limit = limitParam == null || limitParam === '' ? undefined : Number(limitParam);
    const plans = await listActionPlans(supabase, accountId, {
      ...(limit === undefined || Number.isNaN(limit) ? {} : { limit }),
    });
    return NextResponse.json({ plans });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * POST /api/ai-actions/plans — draft a new action plan from a
 * natural-language request.
 *
 * Body: { requestText: string }
 *
 * Read tier: any authenticated account member; the plan is created
 * in `pending` state and NEVER executes on this call. A subsequent
 * approval call is required to send any WhatsApp message or create
 * any follow-up.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await getCurrentAccount();

    const userLimit = checkRateLimit(`ai-actions:${userId}`, RATE_LIMITS.aiDraft);
    if (!userLimit.success) return rateLimitResponse(userLimit);

    const body = await request.json().catch(() => null);
    const requestText =
      body && typeof body.message === 'string'
        ? body.message
        : body && typeof body.requestText === 'string'
          ? body.requestText
          : '';
    const result = await createActionPlan(supabase, accountId, userId, {
      requestText,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof AiActionValidationError) {
      return NextResponse.json({ error: error.message } as RouteError, {
        status: error.status,
      });
    }
    return toErrorResponse(error);
  }
}
