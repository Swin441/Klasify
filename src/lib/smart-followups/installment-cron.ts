// ============================================================
// Installment reminder — daily IST cron wiring (Phase 2B Step 3).
//
// The SCHEDULER half of the installment-reminder automation. This
// module is deliberately thin glue over two existing pieces:
//
//   - ./installment-reminder — the PURE date-state evaluator (the
//     single source of truth for whether an installment is eligible;
//     this module never classifies dates itself),
//   - ./service runRuleForAdmission() — the EXISTING Smart Follow-ups
//     execution core (rule lookup, the atomic automation_executions
//     UNIQUE(account_id, dedupe_key) claim, open-follow-up reuse,
//     follow-up creation, the optional no-variables WhatsApp send and
//     history finalisation).
//
// One pass:
//   1. derive today's Asia/Kolkata (IST) calendar date,
//   2. scan a bounded superset of unpaid/partially-paid fee
//      installments that could possibly be eligible today,
//   3. load each involved account's `installment_reminder` rule
//      (missing/disabled rules skip the account safely),
//   4. re-read each installment fresh (narrowing the payment race),
//      re-run the pure evaluator on the fresh state,
//   5. route eligible installments through runRuleForAdmission with
//      the deterministic installmentReminderDedupeKey — the as-of
//      date IS the dedupe window, so duplicate cron invocations on
//      the same day can never create a second reminder.
//
// Hard boundaries (Phase 2B Step 3):
//   - READ-ONLY with respect to accounting. No writes to payments,
//     payment_allocations, fee_installments or admissions — every
//     query here is a SELECT; all writes happen inside the existing
//     execution core and touch only automation tables,
//   - NO WhatsApp template variables (Step 4 work),
//   - NO payment-event integration,
//   - the legacy admission-level `fee_outstanding` trigger is
//     untouched and may still fire alongside this rule.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { toNumber } from '../fees/service';
import {
  evaluateInstallmentReminder,
  installmentReminderDedupeKey,
  parseDateOnlyToUtcMs,
  type InstallmentReminderEvaluation,
} from './installment-reminder';
import { runRuleForAdmission, type AutomationRuleRow } from './service';
import { THRESHOLD_MAX, validateThresholdValue } from './validation';

// ------------------------------------------------------------
// IST "today" — the only clock access in the scheduler
// ------------------------------------------------------------

/**
 * Today's calendar date in Asia/Kolkata as YYYY-MM-DD.
 *
 * Uses the same Intl-based derivation as the follow-ups module's
 * asiaKolkataDayBounds() (src/lib/follow-ups/validation.ts): 'en-CA'
 * formats directly as YYYY-MM-DD in the requested zone. NEVER
 * `new Date().toISOString().slice(0, 10)` — that is the UTC date and
 * is wrong between 18:30 UTC and 24:00 UTC, when India has already
 * moved to the next calendar day (IST = UTC+05:30, no DST).
 */
export function todayIstDateOnly(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/**
 * Pure YYYY-MM-DD shift on a UTC-midnight anchor (leap-safe). The
 * input is validated by parseDateOnlyToUtcMs, so a malformed date can
 * never silently produce a nonsense horizon.
 */
function shiftDateOnly(dateStr: string, days: number): string {
  const ms = parseDateOnlyToUtcMs(dateStr) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

// ------------------------------------------------------------
// Cron step
// ------------------------------------------------------------

function throwDbError(what: string): never {
  throw new Error(`Failed to ${what}`);
}

/** The installment columns the scheduler needs (SELECT-only). */
interface InstallmentCandidateRow {
  id: string;
  account_id: string;
  admission_id: string;
  installment_number: number;
  amount: number | string;
  due_date: string;
  amount_paid: number | string;
  status: string;
}

const INSTALLMENT_COLUMNS =
  'id, account_id, admission_id, installment_number, amount, due_date, amount_paid, status';

/**
 * Runaway guard for one pass. The query is already bounded by the
 * due-date horizon (future installments are the vast majority of
 * rows); overdue-unpaid installments are unbounded by design (the
 * evaluator never expires them), so this limit exists only to keep a
 * pathological database from producing an unbounded response.
 */
const CRON_BATCH_LIMIT = 5000;

/** Operational summary returned by one daily pass. */
export interface InstallmentReminderCronResult {
  ok: true;
  /** Asia/Kolkata calendar date the pass evaluated (the dedupe window). */
  asOfDate: string;
  /** Accounts whose installment_reminder rule was enabled and processed. */
  accountsEvaluated: number;
  /** Installments actually passed through the pure evaluator (fresh state). */
  installmentsEvaluated: number;
  /** Installments the evaluator marked eligible. */
  eligible: number;
  /** Reminders created through the existing execution core. */
  created: number;
  /** Executions that lost the automation_executions dedupe claim (same day). */
  deduplicated: number;
  /** Eligible runs that reused an already-open follow-up for the student. */
  openFollowUps: number;
  /** Installments whose fresh state showed remaining <= 0. */
  skippedPaid: number;
  /** Unpaid installments outside every configured window. */
  skippedNotEligible: number;
  /** Accounts with no installment_reminder rule row (skip safely). */
  skippedNoRule: number;
  /** Accounts whose rule is disabled (or misconfigured beyond repair). */
  skippedDisabled: number;
  /** Individual installment/account failures (never fatal to the pass). */
  failed: number;
}

export interface InstallmentReminderCronOptions {
  /**
   * Override the IST "today" (manual replays / tests). Defaults to
   * the real Asia/Kolkata clock. Never accepted from a client — the
   * route does not forward request input here.
   */
  asOfDate?: string;
}

/**
 * Resolve the audit identity for cron-written rows. The cron runs on
 * the service-role client with no logged-in user, so — like every
 * other server-side automation (attendance cron, public API, webhook)
 * — writes are attributed to the account's WhatsApp config owner,
 * falling back to the account owner. automation_follow_ups.created_by
 * is NOT NULL with an FK to auth.users, so a real user id is required.
 * Mirrors resolveAuditUserId() in src/lib/api/v1/contacts.ts.
 */
async function resolveCronAuditUserId(
  db: SupabaseClient,
  accountId: string,
): Promise<string | null> {
  const { data: config, error: configErr } = await db
    .from('whatsapp_config')
    .select('user_id')
    .eq('account_id', accountId)
    .maybeSingle();
  if (!configErr) {
    const configOwner = (config as { user_id?: string } | null)?.user_id;
    if (configOwner) return configOwner;
  }
  const { data: account, error: accountErr } = await db
    .from('accounts')
    .select('owner_user_id')
    .eq('id', accountId)
    .maybeSingle();
  if (accountErr) return null;
  return (account as { owner_user_id?: string } | null)?.owner_user_id ?? null;
}

/** Plain-text follow-up description for one evaluation (staff-facing). */
function describeState(
  installmentNumber: number,
  evaluation: InstallmentReminderEvaluation,
): string {
  if (evaluation.state === 'overdue') {
    return `Installment ${installmentNumber} is overdue by ${evaluation.daysOverdue} day(s).`;
  }
  if (evaluation.state === 'due_today') {
    return `Installment ${installmentNumber} is due today.`;
  }
  return `Installment ${installmentNumber} is due on ${evaluation.dueDate}.`;
}


/**
 * One daily pass of the installment_reminder automation (Asia/Kolkata
 * scoped). Safe to run repeatedly or concurrently on the same day —
 * runRuleForAdmission's UNIQUE(account_id, dedupe_key) claim on
 * automation_executions is the idempotency boundary and the dedupe
 * window is one IST calendar day per installment.
 *
 * Account scoping: tenant boundaries are derived from the database
 * itself (fee_installments rows carry account_id; each account's rule
 * is matched by rule.account_id). Nothing is accepted from a client.
 */
export async function runInstallmentReminderCronStep(
  db: SupabaseClient,
  options: InstallmentReminderCronOptions = {},
): Promise<InstallmentReminderCronResult> {
  const asOfDate = options.asOfDate ?? todayIstDateOnly();
  const result: InstallmentReminderCronResult = {
    ok: true,
    asOfDate,
    accountsEvaluated: 0,
    installmentsEvaluated: 0,
    eligible: 0,
    created: 0,
    deduplicated: 0,
    openFollowUps: 0,
    skippedPaid: 0,
    skippedNotEligible: 0,
    skippedNoRule: 0,
    skippedDisabled: 0,
    failed: 0,
  };

  // ---- 1. Bounded candidate superset --------------------------------
  // Eligibility today requires due_date <= asOfDate + threshold for
  // SOME rule configuration, and thresholds live in 1..99
  // (THRESHOLD_MAX). due_date <= asOfDate + THRESHOLD_MAX therefore
  // includes EVERY row the evaluator could ever mark eligible today —
  // all overdue rows included, because there is deliberately NO lower
  // bound (the evaluator never expires overdue installments).
  //
  // `status != 'paid'` is a coarse volume pre-filter only (the payment
  // RPC maintains it transactionally with amount_paid, and a partial
  // index exists on exactly this predicate). It never decides
  // eligibility: the evaluator re-derives paid state from
  // amount/amount_paid on a FRESH read below and remains the source
  // of truth. In the impossible direction it can only skip (never
  // spam) a reminder.
  const horizonDate = shiftDateOnly(asOfDate, THRESHOLD_MAX);
  const { data: batch, error: batchErr } = await db
    .from('fee_installments')
    .select(INSTALLMENT_COLUMNS)
    .neq('status', 'paid')
    .lte('due_date', horizonDate)
    .order('due_date', { ascending: true })
    .limit(CRON_BATCH_LIMIT);
  if (batchErr) throwDbError('scan fee installments');

  const rows = ((batch ?? []) as unknown) as InstallmentCandidateRow[];
  if (rows.length === 0) return result;

  // Group by tenant. Row order (due_date asc) is preserved per account.
  const byAccount = new Map<string, InstallmentCandidateRow[]>();
  for (const row of rows) {
    const list = byAccount.get(row.account_id);
    if (list) list.push(row);
    else byAccount.set(row.account_id, [row]);
  }
  const accountIds = [...byAccount.keys()].sort();

  // ---- 2. The involved accounts' installment_reminder rules ---------
  // One account-scoped read; each rule is applied ONLY to its own
  // account's installments via the rule.account_id map. Missing rules
  // skip the account safely (the cron never seeds settings).
  const { data: ruleRows, error: rulesErr } = await db
    .from('automation_rules')
    .select('*')
    .in('account_id', accountIds)
    .eq('rule_key', 'installment_reminder');
  if (rulesErr) throwDbError('load the installment_reminder rules');

  const ruleByAccount = new Map<string, AutomationRuleRow>();
  for (const rule of ((ruleRows ?? []) as unknown) as AutomationRuleRow[]) {
    ruleByAccount.set(rule.account_id, rule);
  }

  // ---- 3. Per-account, per-installment evaluation --------------------
  for (const accountId of accountIds) {
    const rule = ruleByAccount.get(accountId) ?? null;
    if (!rule) {
      result.skippedNoRule += 1;
      continue;
    }
    if (!rule.enabled) {
      result.skippedDisabled += 1;
      continue;
    }

    // The evaluator requires a whole-number 1..99 threshold. A rule
    // saved without one cannot run — skip the account rather than
    // guessing a default configuration.
    const thresholdError = validateThresholdValue(rule.threshold);
    if (thresholdError) {
      console.error(
        '[installment-reminder-cron] skipping account with unusable threshold:',
        thresholdError,
        { account_id: accountId },
      );
      result.skippedDisabled += 1;
      continue;
    }

    const auditUserId = await resolveCronAuditUserId(db, accountId);
    if (!auditUserId) {
      console.error(
        '[installment-reminder-cron] cannot resolve an audit user; skipping account',
        { account_id: accountId },
      );
      result.failed += byAccount.get(accountId)!.length;
      continue;
    }

    result.accountsEvaluated += 1;
    const threshold = Number(rule.threshold);

    for (const candidate of byAccount.get(accountId) ?? []) {
      try {
        // ---- Fresh authoritative read (payment-race narrowing) ----
        // The scan above and this read are moments apart; a payment
        // that committed in between is visible here. The evaluator is
        // re-run on THIS state, so an installment that just became
        // fully paid never gets a reminder.
        const { data: fresh, error: freshErr } = await db
          .from('fee_installments')
          .select(INSTALLMENT_COLUMNS)
          .eq('account_id', accountId)
          .eq('id', candidate.id)
          .maybeSingle();
        if (freshErr) throwDbError('re-read the installment');
        const row = (fresh as unknown) as InstallmentCandidateRow | null;
        if (!row) {
          // Deleted between the scan and the fresh read — nothing to do.
          continue;
        }

        const amount = toNumber(row.amount);
        const amountPaid = toNumber(row.amount_paid);
        result.installmentsEvaluated += 1;

        // ---- PURE evaluator — the single date/paid-state truth -----
        const evaluation = evaluateInstallmentReminder({
          amount,
          amountPaid,
          dueDate: row.due_date,
          asOfDate,
          threshold,
        });

        if (!evaluation.eligible) {
          if (evaluation.remainingAmount <= 0) result.skippedPaid += 1;
          else result.skippedNotEligible += 1;
          continue;
        }
        result.eligible += 1;

        // ---- Existing Smart Follow-ups execution core --------------
        // Owns the rule re-check, the atomic dedupe claim, open-
        // follow-up reuse, follow-up creation and the optional
        // no-variables template send. Structured context only — no
        // WhatsApp template interpolation happens here (Step 4).
        const outcome = await runRuleForAdmission(db, accountId, auditUserId, {
          ruleKey: 'installment_reminder',
          admissionId: row.admission_id,
          dedupeKey: installmentReminderDedupeKey(
            accountId,
            row.admission_id,
            row.id,
            asOfDate,
          ),
          title: 'Installment payment reminder',
          description: describeState(row.installment_number, evaluation),
          context: {
            installment_id: row.id,
            installment_number: row.installment_number,
            amount,
            amount_paid: amountPaid,
            remaining_amount: evaluation.remainingAmount,
            due_date: evaluation.dueDate,
            as_of_date: evaluation.asOfDate,
            days_until_due: evaluation.daysUntilDue,
            days_overdue: evaluation.daysOverdue,
            reminder_state: evaluation.state,
            account_id: accountId,
            admission_id: row.admission_id,
          },
        });

        if (outcome.outcome === 'created') result.created += 1;
        else if (outcome.outcome === 'duplicate') result.deduplicated += 1;
        else if (outcome.outcome === 'open_follow_up')
          result.openFollowUps += 1;
        else result.skippedDisabled += 1; // defensive: rule flipped mid-run
      } catch (error) {
        // One bad installment/account must never abort the daily run.
        result.failed += 1;
        console.error(
          '[installment-reminder-cron] installment processing failed:',
          error instanceof Error ? error.message : error,
          {
            account_id: accountId,
            admission_id: candidate.admission_id,
            installment_id: candidate.id,
          },
        );
      }
    }
  }

  return result;
}

// ------------------------------------------------------------
// Payment-event trigger (Phase 2B Step 5)
// ------------------------------------------------------------

/**
 * Operational summary returned by one payment-event pass. Always scoped
 * to exactly one account, so `accountsEvaluated` is 1 when a rule is
 * evaluated (0 when the run exits early on a missing/disabled rule).
 */
export interface InstallmentReminderPaymentTriggerResult {
  ok: true;
  /** Asia/Kolkata calendar date the trigger evaluated (the dedupe window). */
  asOfDate: string;
  /** Account evaluated (always the payment's own account; 1 when evaluated). */
  accountsEvaluated: number;
  /** Installments actually passed through the pure evaluator (fresh state). */
  installmentsEvaluated: number;
  /** Installments the evaluator marked eligible. */
  eligible: number;
  /** Reminders created through the existing execution core. */
  created: number;
  /** Executions that lost the automation_executions dedupe claim (same day). */
  deduplicated: number;
  /** Eligible runs that reused an already-open follow-up for the student. */
  openFollowUps: number;
  /** Installments whose fresh state showed remaining <= 0. */
  skippedPaid: number;
  /** Unpaid installments outside every configured window. */
  skippedNotEligible: number;
  /** Account has no installment_reminder rule row (skip safely). */
  skippedNoRule: number;
  /** Account rule is disabled or has an unusable threshold (skip safely). */
  skippedDisabled: number;
  /** Individual installment evaluation failures (never fatal to the event). */
  failed: number;
}

export interface InstallmentReminderPaymentOptions {
  /**
   * Override the IST "today" (manual replays / tests). Defaults to
   * the real Asia/Kolkata clock. Never accepted from a client.
   */
  asOfDate?: string;
  /** Clock override for tests — forwarded to todayIstDateOnly(). */
  now?: Date;
}

/**
 * Trigger installment-reminder re-evaluation AFTER a successful
 * installment payment.
 *
 * Called by the installment payment route once `recordInstallmentPayment()`
 * has committed. The trigger evaluates ONLY the installments named in
 * `installmentIds` — typically the allocations from the payment result —
 * using the SAME pure evaluator ({@link evaluateInstallmentReminder}) and
 * the SAME execution core ({@link runRuleForAdmission}) as the daily cron.
 *
 * Deduplication is identical to the cron path:
 * {@link installmentReminderDedupeKey} derives a key whose date component is
 * the IST calendar day, so a payment event and a same-day cron pass converge
 * on the same `automation_executions` UNIQUE(account_id, dedupe_key) claim.
 * The next calendar day derives a fresh key.
 *
 * Accounting safety — the transaction boundary:
 *   BEGIN  →  accounting RPC (record_installment_payment)  →  COMMIT
 *   then   →  this trigger (observe-only automation)
 *
 * This trigger performs NO writes to payments, payment_allocations,
 * fee_installments or admissions — every query here is a SELECT; all writes
 * happen inside the existing execution core and touch only automation tables.
 * An automation exception or WhatsApp failure here CANNOT roll back or
 * corrupt the payment: the route wraps the call in its own try/catch and
 * logs only. The payment has already committed and is authoritative.
 *
 * Freshness: every installment is re-read from the database at evaluation
 * time so the evaluator never operates on stale request-body values.
 */
export async function evaluateInstallmentRemindersOnPayment(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  admissionId: string,
  installmentIds: readonly string[],
  options: InstallmentReminderPaymentOptions = {},
): Promise<InstallmentReminderPaymentTriggerResult> {
  const asOfDate = options.asOfDate ?? todayIstDateOnly(options.now);
  const result: InstallmentReminderPaymentTriggerResult = {
    ok: true,
    asOfDate,
    accountsEvaluated: 0,
    installmentsEvaluated: 0,
    eligible: 0,
    created: 0,
    deduplicated: 0,
    openFollowUps: 0,
    skippedPaid: 0,
    skippedNotEligible: 0,
    skippedNoRule: 0,
    skippedDisabled: 0,
    failed: 0,
  };

  // Nothing to do — a payment without affected installments must not
  // touch the database at all (guards the legacy path).
  if (installmentIds.length === 0) return result;

  // ---- 1. Load the account's installment_reminder rule (account-scoped) ----
  // Account scoping is database-level: every query below is scoped by
  // account_id, so Account A can never touch Account B's installments or
  // rules. No client-supplied account value is trusted.
  const { data: ruleData, error: ruleErr } = await db
    .from('automation_rules')
    .select('*')
    .eq('account_id', accountId)
    .eq('rule_key', 'installment_reminder')
    .maybeSingle();
  if (ruleErr) throwDbError('load the installment_reminder rule');
  const ruleRows = (ruleData as unknown) as AutomationRuleRow | AutomationRuleRow[] | null;
  const rule = (Array.isArray(ruleRows) ? (ruleRows[0] ?? null) : ruleRows) ?? null;

  // Missing rule → skip safely. We NEVER seed settings as a payment side-effect.
  if (!rule) {
    result.skippedNoRule = 1;
    return result;
  }
  // Disabled rule → skip safely.
  if (!rule.enabled) {
    result.skippedDisabled = 1;
    return result;
  }

  // The evaluator requires a whole-number 1..99 threshold. An invalid
  // threshold means the rule was misconfigured — skip rather than guess.
  const thresholdError = validateThresholdValue(rule.threshold);
  if (thresholdError) {
    console.error(
      '[installment-reminder-payment] skipping account with unusable threshold:',
      thresholdError,
      { account_id: accountId },
    );
    result.skippedDisabled = 1;
    return result;
  }
  const threshold = Number(rule.threshold);
  // Exactly the one account the payment was authoritative for.
  result.accountsEvaluated = 1;

  // ---- 2. Per-installment evaluation (fresh authoritative reads) ------
  for (const installmentId of installmentIds) {
    try {
      // Fresh read AFTER the payment transaction committed. The result
      // never trusts stale request-body values — a concurrent payment
      // between commit and here is visible.
      const { data: fresh, error: freshErr } = await db
        .from('fee_installments')
        .select(INSTALLMENT_COLUMNS)
        .eq('account_id', accountId)
        .eq('id', installmentId)
        .maybeSingle();
      if (freshErr) throwDbError('re-read the installment');
      // Soft miss: deleted between payment and eval, OR another tenant's
      // row invisible to this account-scoped read — nothing to do.
      const row = (fresh as unknown) as InstallmentCandidateRow | null;
      if (!row) continue;

      const amount = toNumber(row.amount);
      const amountPaid = toNumber(row.amount_paid);
      result.installmentsEvaluated += 1;

      // ---- PURE evaluator — the single date/paid-state truth ----
      const evaluation = evaluateInstallmentReminder({
        amount,
        amountPaid,
        dueDate: row.due_date,
        asOfDate,
        threshold,
      });

      if (!evaluation.eligible) {
        if (evaluation.remainingAmount <= 0) result.skippedPaid += 1;
        else result.skippedNotEligible += 1;
        continue;
      }
      result.eligible += 1;

      // ---- Existing Smart Follow-ups execution core ----
      // Owns the rule re-check, the atomic dedupe claim, open-follow-up
      // reuse, follow-up creation and the optional WhatsApp send.
      const outcome = await runRuleForAdmission(db, accountId, userId, {
        ruleKey: 'installment_reminder',
        admissionId: row.admission_id,
        dedupeKey: installmentReminderDedupeKey(
          accountId,
          row.admission_id,
          row.id,
          asOfDate,
        ),
        title: 'Installment payment reminder',
        description: describeState(row.installment_number, evaluation),
        context: {
          installment_id: row.id,
          installment_number: row.installment_number,
          amount,
          amount_paid: amountPaid,
          remaining_amount: evaluation.remainingAmount,
          due_date: evaluation.dueDate,
          as_of_date: evaluation.asOfDate,
          days_until_due: evaluation.daysUntilDue,
          days_overdue: evaluation.daysOverdue,
          reminder_state: evaluation.state,
          account_id: accountId,
          admission_id: row.admission_id,
        },
      });

      if (outcome.outcome === 'created') result.created += 1;
      else if (outcome.outcome === 'duplicate') result.deduplicated += 1;
      else if (outcome.outcome === 'open_follow_up') result.openFollowUps += 1;
      else result.skippedDisabled += 1; // defensive: rule flipped mid-run
    } catch (error) {
      // One bad installment must never abort the payment event.
      // The failure is counted and logged; the payment already committed.
      result.failed += 1;
      console.error(
        '[installment-reminder-payment] installment processing failed:',
        error instanceof Error ? error.message : error,
        { account_id: accountId, admission_id: admissionId, installment_id: installmentId },
      );
    }
  }

  return result;
}

