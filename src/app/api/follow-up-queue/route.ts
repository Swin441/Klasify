import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import {
  SmartFollowUpsValidationError,
  countPendingFollowUps,
  listFollowUps,
} from '@/lib/smart-followups/service'
import { validateQueueStatusFilter } from '@/lib/smart-followups/validation'
import { isValidUuid } from '@/lib/deals/validation'

interface RouteError {
  error: string
}

/**
 * GET /api/follow-up-queue — the staff follow-up queue.
 *
 * Query: ?status=pending|completed|dismissed|all (default pending)
 *        &limit=1..200 (default 100)
 *        &admission_id=<uuid> (Student 360 drill-down)
 *
 * Every response also carries the exact pending count for header
 * badges. Read tier: any authenticated account member; the account is
 * derived from the session and every query is scoped by it.
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const search = new URL(request.url).searchParams

    const statusParam = search.get('status') ?? 'pending'
    const statusError = validateQueueStatusFilter(statusParam)
    if (statusError) {
      return NextResponse.json({ error: statusError } as RouteError, {
        status: 400,
      })
    }

    const admissionId = search.get('admission_id')
    if (admissionId && !isValidUuid(admissionId)) {
      return NextResponse.json(
        { error: 'admission_id must be a valid UUID' } as RouteError,
        { status: 400 },
      )
    }

    const limitParam = search.get('limit')
    const limit =
      limitParam == null || limitParam === '' ? undefined : Number(limitParam)

    const [followUps, pendingCount] = await Promise.all([
      listFollowUps(supabase, accountId, {
        status: statusParam as 'pending' | 'completed' | 'dismissed' | 'all',
        admissionId: admissionId ?? undefined,
        limit,
      }),
      countPendingFollowUps(supabase, accountId),
    ])

    return NextResponse.json({ followUps, pendingCount })
  } catch (error) {
    if (error instanceof SmartFollowUpsValidationError) {
      return NextResponse.json({ error: error.message } as RouteError, {
        status: 400,
      })
    }
    return toErrorResponse(error)
  }
}
