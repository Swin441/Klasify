import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  AdmissionNotFoundError,
  AdmissionValidationError,
  cancelAdmission,
  getAdmission,
  updateAdmission,
  type AdmissionUpdateInput,
} from '@/lib/admissions/service'

interface RouteContext {
  params: Promise<{ id: string }>
}

function handleError(error: unknown) {
  if (error instanceof AdmissionValidationError) {
    return NextResponse.json({ error: error.message }, { status: 400 })
  }
  if (error instanceof AdmissionNotFoundError) {
    return NextResponse.json({ error: error.message }, { status: 404 })
  }
  return toErrorResponse(error)
}

export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { id } = await params
    const admission = await getAdmission(supabase, accountId, id)
    return NextResponse.json({ admission })
  } catch (error) {
    return handleError(error)
  }
}

export async function PATCH(request: Request, { params }: RouteContext) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const admission = await updateAdmission(
      supabase,
      accountId,
      id,
      body as AdmissionUpdateInput,
    )
    return NextResponse.json({ admission })
  } catch (error) {
    return handleError(error)
  }
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const { id } = await params
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    if (body.action === 'cancel') {
      const admission = await cancelAdmission(supabase, accountId, id)
      return NextResponse.json({ admission })
    }
    return NextResponse.json({ error: 'Unknown admission action' }, { status: 400 })
  } catch (error) {
    return handleError(error)
  }
}