import { NextResponse } from 'next/server'

/**
 * Schedule API route — HIDDEN: removed from active use and navigation.
 * Kept in place only so that no import paths break.
 */
export async function GET(request: Request) {
  return NextResponse.json({ data: [] })
}

export async function POST(request: Request) {
  return NextResponse.json({ success: true, id: null })
}