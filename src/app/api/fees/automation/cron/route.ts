import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { runInstallmentReminderCronStep } from '@/lib/smart-followups/installment-cron'

/**
 * Daily installment-reminder pass (Phase 2B Step 3).
 *
 * Determines today's Asia/Kolkata calendar date, evaluates every
 * unpaid/partially-paid fee installment against the account's
 * `installment_reminder` automation rule, and routes eligible ones
 * through the EXISTING Smart Follow-ups execution core
 * (runRuleForAdmission) — which owns the follow-up creation, the
 * optional no-variables WhatsApp template send, and the atomic
 * automation_executions UNIQUE(account_id, dedupe_key) claim that
 * makes duplicate invocations safe (the dedupe window is one IST
 * calendar day per installment).
 *
 * Read-only with respect to accounting: no payments,
 * payment_allocations, fee_installments or admissions.amount_paid
 * writes happen on this path.
 *
 * Meant to be hit on a schedule shortly after midnight IST (Vercel
 * Cron / external pinger) with an `x-cron-secret` header matching
 * `INSTALLMENT_REMINDER_CRON_SECRET` (falls back to
 * `AUTOMATION_CRON_SECRET`). Repeated or concurrent hits on the same
 * IST day dedupe to no-ops.
 *
 *   GET {app}/api/fees/automation/cron
 *   header: x-cron-secret: <INSTALLMENT_REMINDER_CRON_SECRET>
 */
export async function GET(request: Request) {
  const expected =
    process.env.INSTALLMENT_REMINDER_CRON_SECRET ||
    process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const supplied = request.headers.get('x-cron-secret') ?? ''
  const suppliedBuf = Buffer.from(supplied)
  const expectedBuf = Buffer.from(expected)
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const result = await runInstallmentReminderCronStep(supabaseAdmin())
    return NextResponse.json(result)
  } catch (error) {
    console.error('[installment-reminder-cron] step failed:', error)
    return NextResponse.json(
      { error: 'installment reminder cron step failed' },
      { status: 500 },
    )
  }
}
