import { NextResponse } from 'next/server';

import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  AiActionConflictError,
  AiActionExpiredError,
  AiActionNotFoundError,
  AiActionValidationError,
  approveAndExecuteActionPlan,
} from '@/lib/ai-actions/service';
import { isValidUuid } from '@/lib/deals/validation';

interface RouteContext {
  params: Promise<{ id: string }>;
}

interface RouteError {
  error: string;
}

function handleError(error: unknown): NextResponse {
  if (error instanceof AiActionValidationError) {
    return NextResponse.json({ error: error.message } as RouteError, {
      status: error.status,
    });
  }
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
  if (error instanceof AiActionExpiredError) {
    return NextResponse.json({ error: error.message } as RouteError, {
      status: 410,
    });
  }
  return toErrorResponse(error);
}

/**
 * POST /api/ai-actions/plans/[id]/approve — approve a plan and
 * execute it through the existing WhatsApp / smart-followups core.
 *
 * Body: { templateId?: string }   (only meaningful for WhatsApp plans;
 *                                  the template must be one of the
 *                                  account's APPROVED ones)
 *
 * Write tier: 'agent' (matches the RLS agent-write convention and the
 * smart-followups automation rules). Foreign or unknown ids are a
 * uniform 404; expired or already-processed plans are 410 / 409.
 */
export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');
    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json(
        { error: 'Action plan not found' } as RouteError,
        { status: 404 },
      );
    }

    const body = (await request.json().catch(() => null)) as
      | { templateId?: unknown }
      | null;
    const templateId =
      body && typeof body.templateId === 'string' ? body.templateId : null;

    const result = await approveAndExecuteActionPlan(
      supabase,
      accountId,
      userId,
      id,
      { templateId },
    );
    return NextResponse.json(result);
  } catch (error) {
    return handleError(error);
  }
}
