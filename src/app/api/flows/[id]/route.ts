import { NextResponse } from 'next/server'

/**
 * Flow [id] API routes — HIDDEN: removed from active use.
 * Kept in place only so that no import paths break.
 */
export async function GET(
  request: Request,
  { params }: { params: { id: string } }
) {
  return NextResponse.json({ data: null, id: params.id })
}

export async function POST(
  request: Request,
  { params }: { params: { id: string } }
) {
  return NextResponse.json({ success: true, id: params.id })
}