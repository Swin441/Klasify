import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  AdmissionNotFoundError,
  AdmissionValidationError,
  recordPayment,
  type PaymentInput,
} from '@/lib/admissions/service'
// Phase 10: automation evaluation runs AFTER the authoritative write.
// This legacy endpoint updates the admission aggregate directly (the
// Phase 6 ledger route is the other live path) — both feed the
// fee-outstanding rule so no money write escapes evaluation.
import { evaluateFeeStateChanged } from '@/lib/smart-followups/triggers'

interface RouteContext {
  params: Promise<{ id: string }>
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const admission = await recordPayment(supabase, accountId, id, body as PaymentInput)

    // Smart follow-ups (Phase 10): logged failures never break the response.
    try {
      await evaluateFeeStateChanged(supabase, accountId, userId, id)
    } catch (automationError) {
      console.error('[automations] fee evaluation failed:', automationError)
    }

    return NextResponse.json({ admission })
  } catch (error) {
    if (error instanceof AdmissionValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    if (error instanceof AdmissionNotFoundError) {
      return NextResponse.json({ error: error.message }, { status: 404 })
    }
    return toErrorResponse(error)
  }
}