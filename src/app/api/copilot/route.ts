import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { runCopilot } from '@/lib/copilot/service'
import { validateMessage } from '@/lib/copilot/validation'
import { CopilotError } from '@/lib/copilot/types'
import {
  detectActionIntent,
  detectActionDomain,
} from '@/lib/ai-actions/validation'
import {
  AiActionValidationError,
  createActionPlan,
} from '@/lib/ai-actions/service'

/**
 * POST /api/copilot
 *
 * Ask the Institute Copilot a natural-language question about your
 * coaching institute. The server:
 *   1. authenticates the caller (any account member — read-only),
 *   2. rates-limits per user,
 *   3. validates the question,
 *   4. classifies intent (keyword routing),
 *   5. retrieves account-scoped, bounded data,
 *   6. calls the account's BYO AI provider,
 *   7. validates the structured response,
 *   8. returns the typed CopilotResponse.
 *
 * Errors:
 *   400  malformed question / AI not configured
 *   401  unauthenticated (toErrorResponse)
 *   403  authenticated but not linked to an account
 *   429  rate limited
 *   502  provider failure or invalid model response
 *   500  infrastructure failure (internals never leak)
 */
/**
 * GET /api/copilot
 *
 * Configuration probe for the Copilot UI. Read-only, no tokens spent —
 * tells the client whether an AI provider key is configured for the
 * account so it can show the "not configured" state before the first
 * question. Never exposes provider details, only a boolean.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const config = await loadAiConfig(supabase, accountId)
    return NextResponse.json({ configured: !!config })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await getCurrentAccount()

    const userLimit = checkRateLimit(`copilot:${userId}`, RATE_LIMITS.copilot)
    if (!userLimit.success) return rateLimitResponse(userLimit)

    const body = await request.json().catch(() => null)
    const question = body && typeof body.message === 'string' ? body.message : ''

    const { message, error } = validateMessage(question)
    if (!message || error) {
      return NextResponse.json(
        { error: error ?? 'invalid question', code: 'invalid_input' },
        { status: 400 },
      )
    }

    // Phase 13: if the question is an actionable request, draft a
    // SERVER-GENERATED plan and return it as a draft alongside the
    // informational copilot answer (the answer is suppressed for
    // pure action questions, where the model has nothing helpful
    // to add). The plan is the ONLY thing the client shows as
    // "next steps" — the user must approve before any side-effect
    // runs.
    const intent = detectActionIntent(message)
    if (intent.actionable && intent.actionType) {
      try {
        const plan = await createActionPlan(supabase, accountId, userId, {
          requestText: message,
        })
        const targetCount = plan.plan.payload.actions.reduce(
          (sum, a) => sum + a.targets.length,
          0,
        )
        const firstAction = plan.plan.payload.actions[0]
        const summary = summariseActionPlan(intent.actionType, targetCount, message)
        return NextResponse.json({
          kind: 'action_plan',
          summary,
          answer: summary,
          insights: [],
          actions: [],
          domains: ['students' as const],
          actionPlan: {
            planId: plan.plan.id,
            summary,
            targetCount,
            actionType: firstAction?.type ?? intent.actionType,
            requestText: plan.plan.requestText,
            plan: plan.plan,
          },
        })
      } catch (err) {
        if (err instanceof AiActionValidationError) {
          return NextResponse.json(
            {
              kind: 'action_error',
              summary: err.message,
              answer: err.message,
              insights: [],
              actions: [],
              domains: [detectActionDomain(message) === 'fees' ? ('fees' as const) : ('attendance' as const)],
              error: err.message,
            },
            { status: 400 },
          )
        }
        throw err
      }
    }

    const response = await runCopilot(supabase, accountId, userId, message)
    return NextResponse.json(response)
  } catch (err) {
    if (err instanceof CopilotError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      )
    }
    return toErrorResponse(err)
  }
}

function summariseActionPlan(
  actionType: 'create_follow_up' | 'send_whatsapp_template',
  targetCount: number,
  request: string,
): string {
  if (actionType === 'create_follow_up') {
    return `Drafted ${targetCount} follow-up${targetCount === 1 ? '' : 's'} from: "${truncate(request, 80)}"`
  }
  return `Drafted a WhatsApp reminder to ${targetCount} student${targetCount === 1 ? '' : 's'} from: "${truncate(request, 80)}"`
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`
}
