import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  DealValidationError,
  createDeal,
  type DealCreateInput,
} from '@/lib/deals/service'

export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('deals')
      .select(
        `id, title, contact:contacts(id, name, phone),
         exam:exams(id, name), course:courses(id, name), batch:batches(id, name)`,
      )
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
    if (error) throw error
    return NextResponse.json({ deals: data ?? [] })
  } catch (error) {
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
    const deal = await createDeal(
      supabase,
      accountId,
      userId,
      body as DealCreateInput,
    )
    return NextResponse.json({ deal }, { status: 201 })
  } catch (error) {
    if (error instanceof DealValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    return toErrorResponse(error)
  }
}