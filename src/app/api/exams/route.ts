import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'

/**
 * Exams API route — HIDDEN: removed from active use and navigation.
 * Kept in place only so that no import paths break.
 * Kept feature: coaching-catalog depends on shared types from lib/coaching/service.ts
 */
export async function GET(request: Request) {
  try {
    const { success } = await requireRole('agent')
    if (!success) return toErrorResponse(new Error('unauthorized'))
    return NextResponse.json({ data: [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  return NextResponse.json({ success: false, error: 'hidden' }, { status: 404 })
}