import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { ensureDefaultCoachingPipeline } from '@/lib/pipelines/service'

/**
 * Admin-gated initializer for the account's default coaching
 * pipeline. Idempotent: repeated calls adopt the existing pipeline
 * and only add missing stages. Invoked from the admissions UI when
 * the counsellor first opens the module.
 */
export async function POST() {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const result = await ensureDefaultCoachingPipeline(supabase, accountId, userId)
    return NextResponse.json({ pipeline: result })
  } catch (error) {
    return toErrorResponse(error)
  }
}