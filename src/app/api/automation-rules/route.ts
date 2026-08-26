import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { listAutomationRules } from '@/lib/smart-followups/service'

// Naming note: the legacy CRM flow engine owns /api/automations — this
// Phase 10 domain lives under /api/automation-rules to keep them apart.

/**
 * GET /api/automation-rules — the account's five automation rules in
 * canonical order. Missing defaults are seeded lazily so a fresh
 * account renders complete settings cards.
 *
 * Read tier: any authenticated account member (rules are settings the
 * whole staff benefits from seeing); writes require 'agent' on PATCH.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const rules = await listAutomationRules(supabase, accountId)
    return NextResponse.json({ rules })
  } catch (error) {
    return toErrorResponse(error)
  }
}
