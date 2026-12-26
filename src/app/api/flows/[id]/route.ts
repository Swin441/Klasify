import { NextResponse } from 'next/server'

/**
 * Flow [id] API routes — HIDDEN: removed from active use.
 * Kept in place only so that no import paths break.
 */
export async function GET(
  request: Request
) {
  return NextResponse.json({ data: null })
}

export async function POST(
  request: Request
) {
  return NextResponse.json({ success: true })
}