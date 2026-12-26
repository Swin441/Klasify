import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'

/**
 * Exams [id] API route — HIDDEN: removed from active use and navigation.
 * Kept in place only so that no import paths break.
 */
export async function GET(
  request: Request
) {
  try {
    await requireRole('agent')
    return NextResponse.json({ data: null })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(
  request: Request
) {
  return NextResponse.json({ success: false, error: 'hidden' }, { status: 404 })
}