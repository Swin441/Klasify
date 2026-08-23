import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  AdmissionNotFoundError,
  AdmissionValidationError,
  recordPayment,
  type PaymentInput,
} from '@/lib/admissions/service'

interface RouteContext {
  params: Promise<{ id: string }>
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const admission = await recordPayment(supabase, accountId, id, body as PaymentInput)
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