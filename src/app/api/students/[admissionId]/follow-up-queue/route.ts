import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { isValidUuid } from '@/lib/deals/validation'
import {
  SmartFollowUpsNotFoundError,
  listStudentFollowUps,
} from '@/lib/smart-followups/service'

interface RouteContext {
  params: Promise<{ admissionId: string }>
}

interface RouteError {
  error: string
}

/**
 * GET /api/students/[admissionId]/follow-up-queue — compact per-student
 * feed for the Student 360 section (latest few follow-ups, any status,
 * so staff see open AND recently handled work).
 *
 * Read-only side effect of opening a page — this endpoint NEVER
 * creates or evaluates automations; evaluation happens only on
 * authoritative write paths. Read tier: any authenticated account
 * member; foreign/unknown admissions are a plain 404.
 */
export async function GET(
  _request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { admissionId } = await params

    if (!isValidUuid(admissionId)) {
      return NextResponse.json(
        { error: 'admission ID is required' } as RouteError,
        { status: 400 },
      )
    }

    const followUps = await listStudentFollowUps(supabase, accountId, admissionId)
    return NextResponse.json({ followUps })
  } catch (error) {
    if (error instanceof SmartFollowUpsNotFoundError) {
      return NextResponse.json({ error: error.message } as RouteError, {
        status: 404,
      })
    }
    return toErrorResponse(error)
  }
}
