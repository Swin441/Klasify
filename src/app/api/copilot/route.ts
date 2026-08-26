import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { runCopilot } from '@/lib/copilot/service'
import { validateMessage } from '@/lib/copilot/validation'
import { CopilotError } from '@/lib/copilot/types'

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
