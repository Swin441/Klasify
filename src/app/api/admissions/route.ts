import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  AdmissionValidationError,
  createAdmissionFromDeal,
  listAdmissions,
  type AdmissionCreateInput,
} from '@/lib/admissions/service'
// Phase 10: automation evaluation runs AFTER the authoritative creation.
import { evaluateAdmissionCreated } from '@/lib/smart-followups/triggers'

export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const search = new URL(request.url).searchParams
    const data = await listAdmissions(supabase, accountId, {
      status: search.get('status') || undefined,
      payment_status: search.get('payment_status') || undefined,
      course_id: search.get('course_id') || undefined,
      batch_id: search.get('batch_id') || undefined,
      counsellor_id: search.get('counsellor_id') || undefined,
      from: search.get('from') || undefined,
      to: search.get('to') || undefined,
    })
    return NextResponse.json({ admissions: data })
  } catch (error) {
    if (error instanceof AdmissionValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    return toErrorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const admission = await createAdmissionFromDeal(
      supabase,
      accountId,
      userId,
      body as AdmissionCreateInput,
    )

    // Smart follow-ups (Phase 10): welcome automation evaluates ONLY
    // after the admission was created. Logged failures never break the
    // response.
    try {
      await evaluateAdmissionCreated(supabase, accountId, userId, admission.id)
    } catch (automationError) {
      console.error('[automations] admission evaluation failed:', automationError)
    }

    return NextResponse.json({ admission }, { status: 201 })
  } catch (error) {
    if (error instanceof AdmissionValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    return toErrorResponse(error)
  }
}