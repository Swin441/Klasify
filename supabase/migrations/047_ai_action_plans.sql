-- ============================================================
-- Migration 047: AI action plans (human-in-the-loop approvals)
--
-- Phase 13 stores one row per proposed AI action plan. The AI can
-- only PROPOSE operational actions; a human approves and the server
-- executes through the authoritative services (smart-followups +
-- shared WhatsApp core). Nothing here mutates admissions directly.
--
-- Status machine:
--   pending -> executing -> completed | partially_completed | failed
--   pending -> cancelled            (human withdrew)
--   pending -> expired              (24h TTL enforced by the service)
--
-- One-plan-executes-once: approval CLAIMS the row by a conditional
-- UPDATE from 'pending' to 'executing'; a second click finds zero
-- matching rows and stands down.
--
-- Tenancy follows migrations 042-046 exactly:
--   * every row carries account_id,
--   * RLS via is_account_member() (writes need 'agent'),
--   * NO client-trusted fields: request text + plan payload are
--     server-generated and re-validated at execution time.
--
-- Also extends automation_follow_ups.trigger_type with a dedicated
-- 'ai_action' value so approved follow-ups are visible in the
-- EXISTING queue without inventing a parallel follow-up system.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ===== AI ACTION PLANS ==============================================
CREATE TABLE IF NOT EXISTS ai_action_plans (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- The member who asked for this plan (audit trail).
  created_by   UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  -- Lifecycle — constrained vocabulary, transitions guarded in code
  -- (conditional update claim) and by these states.
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN (
                 'pending',
                 'approved',
                 'executing',
                 'completed',
                 'partially_completed',
                 'failed',
                 'cancelled',
                 'expired'
               )),
  -- Original natural-language request (bounded like copilot input:
  -- MESSAGE_MAX_LENGTH = 2000 in src/lib/copilot/validation.ts).
  request_text TEXT NOT NULL,
  CONSTRAINT ai_action_plans_request_length
    CHECK (char_length(request_text) <= 2000),
  -- Authoritative action blueprint persisted at proposal time. The
  -- client NEVER supplies this content — approving reads it back.
  plan         JSONB NOT NULL,
  -- Per-target execution outcomes recorded after run (audit).
  result       JSONB,
  error_message TEXT,
  CONSTRAINT ai_action_plans_error_length
    CHECK (error_message IS NULL OR char_length(error_message) <= 1000),
  -- Stale plans must never execute: bound every row's life explicitly.
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_at  TIMESTAMPTZ,
  approved_by  UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  executed_at  TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  expires_at   TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_action_plans_account
  ON ai_action_plans(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_action_plans_pending
  ON ai_action_plans(account_id, status, expires_at)
  WHERE status = 'pending';

ALTER TABLE ai_action_plans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_action_plans_select ON ai_action_plans;
CREATE POLICY ai_action_plans_select ON ai_action_plans FOR SELECT
  USING (is_account_member(account_id));

-- Drafting a plan is read-only analysis materialised — any member may
-- create. Execution/cancellation stays agent-only below.
DROP POLICY IF EXISTS ai_action_plans_insert ON ai_action_plans;
CREATE POLICY ai_action_plans_insert ON ai_action_plans FOR INSERT
  WITH CHECK (is_account_member(account_id));

DROP POLICY IF EXISTS ai_action_plans_update ON ai_action_plans;
CREATE POLICY ai_action_plans_update ON ai_action_plans FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at_ai_action_plans ON ai_action_plans;
CREATE TRIGGER set_updated_at_ai_action_plans BEFORE UPDATE ON ai_action_plans
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ===== FOLLOW-UPS FROM APPROVED AI ACTIONS ==========================
-- Extend the fixed trigger vocabulary of the staff-visible queue so
-- approved plans land in the SAME follow-up system (not a duplicate).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'automation_follow_ups'::regclass
      AND conname = 'automation_follow_ups_trigger_type_check'
      AND pg_get_constraintdef(oid) LIKE '%ai_action%'
  ) THEN
    ALTER TABLE automation_follow_ups
      DROP CONSTRAINT IF EXISTS automation_follow_ups_trigger_type_check;
    ALTER TABLE automation_follow_ups
      ADD CONSTRAINT automation_follow_ups_trigger_type_check
      CHECK (trigger_type IN (
        'attendance_absent',
        'low_attendance',
        'fee_outstanding',
        'admission_welcome',
        'exam_result',
        'ai_action'
      ));
  END IF;
END $$;

COMMENT ON TABLE ai_action_plans IS
  'Phase 13 human-in-the-loop AI action plans. The copilot drafts account-scoped proposals server-side; nothing executes until an agent approves, and every plan expires after 24 hours.';
