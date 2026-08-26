import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { getInstituteOverview } from '@/lib/intelligence/service'
import { parseRangeParam } from '@/lib/intelligence/validation'

/**
 * GET /api/intelligence/overview?range=7d|30d|90d
 *
 * The single account-scoped institute snapshot behind the Phase 11
 * operations dashboard — one request for every KPI, attention issue,
 * chart series and activity row, so the page never fans out.
 *
 * Auth model (matches GET /api/admissions): any authenticated account
 * member may VIEW the dashboard; `accountId` always derives from the
 * session profile, never from the client. There are no writes here,
 * so no role elevation is required and none is invented.
 *
 * Errors:
 *   400  malformed/unknown range parameter
 *   401  unauthenticated (toErrorResponse)
 *   403  authenticated but not linked to an account
 *   500  infrastructure failure — internals never leak to the wire
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount()

    const range = parseRangeParam(
      new URL(request.url).searchParams.get('range'),
    )
    if (range.error !== null) {
      return NextResponse.json({ error: range.error }, { status: 400 })
    }

    const overview = await getInstituteOverview(supabase, accountId, {
      range: range.range,
    })
    return NextResponse.json({ overview })
  } catch (error) {
    return toErrorResponse(error)
  }
}
