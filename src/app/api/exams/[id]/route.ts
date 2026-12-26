import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'

/**
 * Exams [id] API route — HIDDEN: removed from active use and navigation.
 * Kept in place only so that no import paths break.
 */
export async function GET(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const { success } = await requireRole('agent')
    if (!success) return toErrorResponse(new Error('unauthorized'))
    return NextResponse.json({ data: null, id: params.id })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(
  request: Request,
  { params }: { params: { id: string } }
) {
  return NextResponse.json({ success: false, error: 'hidden' }, { status: 404 })
}