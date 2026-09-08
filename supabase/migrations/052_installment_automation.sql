-- ============================================================
-- 052_installment_automation.sql — Phase 2B Step 1
--
-- Widens the fixed smart-followups trigger vocabulary so the
-- Phase 2B installment-reminder automation can store its
-- configuration in the EXISTING automation_rules table and write
-- follow-ups / executions through the EXISTING queue and
-- idempotency boundary (migration 046).
--
-- This migration ONLY adds the 'installment_reminder' value to the
-- three trigger-vocabulary CHECK constraints:
--
--   automation_rules.rule_key            + installment_reminder
--   automation_follow_ups.trigger_type   + installment_reminder
--   automation_executions.trigger_type   + installment_reminder
--
-- Every existing value is preserved — including 'ai_action' on
-- automation_follow_ups.trigger_type (migration 047). No new
-- tables, columns, indexes, policies, triggers or functions.
--
-- Each block is guarded by a pg_constraint probe (same pattern as
-- migration 047), so the migration is safe to apply once or replay.
-- ============================================================

-- ===== 1. AUTOMATION RULES =========================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'automation_rules'::regclass
      AND conname = 'automation_rules_rule_key_check'
      AND pg_get_constraintdef(oid) LIKE '%installment_reminder%'
  ) THEN
    ALTER TABLE automation_rules
      DROP CONSTRAINT IF EXISTS automation_rules_rule_key_check;
    ALTER TABLE automation_rules
      ADD CONSTRAINT automation_rules_rule_key_check
      CHECK (rule_key IN (
        'attendance_absent',
        'low_attendance',
        'fee_outstanding',
        'admission_welcome',
        'exam_result',
        'installment_reminder'
      ));
  END IF;
END $$;

-- ===== 2. AUTOMATION FOLLOW-UPS =====================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'automation_follow_ups'::regclass
      AND conname = 'automation_follow_ups_trigger_type_check'
      AND pg_get_constraintdef(oid) LIKE '%installment_reminder%'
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
        'ai_action',
        'installment_reminder'
      ));
  END IF;
END $$;

-- ===== 3. AUTOMATION EXECUTIONS =====================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'automation_executions'::regclass
      AND conname = 'automation_executions_trigger_type_check'
      AND pg_get_constraintdef(oid) LIKE '%installment_reminder%'
  ) THEN
    ALTER TABLE automation_executions
      DROP CONSTRAINT IF EXISTS automation_executions_trigger_type_check;
    ALTER TABLE automation_executions
      ADD CONSTRAINT automation_executions_trigger_type_check
      CHECK (trigger_type IN (
        'attendance_absent',
        'low_attendance',
        'fee_outstanding',
        'admission_welcome',
        'exam_result',
        'installment_reminder'
      ));
  END IF;
END $$;