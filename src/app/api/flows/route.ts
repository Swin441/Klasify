import { NextResponse } from 'next/server'

/**
 * Flow API routes — HIDDEN: removed from active use.
 * Kept in place only so that no import paths break.
 * All endpoints return empty/neutral responses.
 */

export async function GET(request: Request) {
  return NextResponse.json({ data: [] })
}

export async function POST(request: Request) {
  return NextResponse.json({ success: true, id: null })
}