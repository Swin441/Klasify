-- ============================================================
-- 046_smart_followups.sql — Phase 10: Automation & Smart Follow-ups
-- ============================================================
-- The smallest rule-based automation domain for coaching operations:
--
--   * automation_rules      — one row per trigger type per account
--                             (enabled flag, optional threshold,
--                             optional WhatsApp template)
--   * automation_follow_ups — the staff-visible operational queue an
--                             automation creates work into
--                             (pending / completed / dismissed)
--   * automation_executions — append-oriented execution history with
--                             a UNIQUE (account_id, dedupe_key)
--                             constraint that makes every trigger
--                             idempotent at the database level
--
-- Tenancy follows the exact repo pattern (migrations 042-045): every
-- row carries account_id, RLS uses is_account_member(), writes need
-- 'agent', and admissions are referenced through the COMPOSITE
-- (account_id, admission_id) foreign key so a follow-up or execution
-- can never point at another account's student.
--
-- Deliberately NOT touched: the legacy CRM `follow_ups` table
-- (migration 040, contact/deal-scoped counsellor work) keeps its own
-- domain; this module is admission-scoped and automation-created.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ===== AUTOMATION RULES =============================================
CREATE TABLE IF NOT EXISTS automation_rules (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- One fixed trigger vocabulary for the MVP — not a free-form engine.
  rule_key    TEXT NOT NULL CHECK (rule_key IN (
    'attendance_absent',
    'low_attendance',
    'fee_outstanding',
    'admission_welcome',
    'exam_result'
  )),
  name        TEXT NOT NULL,
  enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  -- Attendance percentage floor for low_attendance only (1-99).
  threshold   INTEGER CHECK (threshold IS NULL OR (threshold >= 1 AND threshold <= 99)),
  -- Optional approved WhatsApp template sent when the rule fires.
  template_id UUID REFERENCES message_templates(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT automation_rules_account_rule_unique UNIQUE (account_id, rule_key),
  CONSTRAINT automation_rules_name_length CHECK (char_length(name) <= 120)
);

-- Composite-FK target key (same convention as idx_admissions_account_id).
CREATE UNIQUE INDEX IF NOT EXISTS idx_automation_rules_account_id
  ON automation_rules(account_id, id);
CREATE INDEX IF NOT EXISTS idx_automation_rules_account
  ON automation_rules(account_id);

ALTER TABLE automation_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS automation_rules_select ON automation_rules;
CREATE POLICY automation_rules_select ON automation_rules FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS automation_rules_insert ON automation_rules;
CREATE POLICY automation_rules_insert ON automation_rules FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS automation_rules_update ON automation_rules;
CREATE POLICY automation_rules_update ON automation_rules FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS automation_rules_delete ON automation_rules;
CREATE POLICY automation_rules_delete ON automation_rules FOR DELETE
  USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at_automation_rules ON automation_rules;
CREATE TRIGGER set_updated_at_automation_rules BEFORE UPDATE ON automation_rules
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();


-- ===== AUTOMATION FOLLOW-UPS (staff queue) ==========================
CREATE TABLE IF NOT EXISTS automation_follow_ups (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  automation_rule_id UUID,
  admission_id       UUID NOT NULL,
  trigger_type       TEXT NOT NULL CHECK (trigger_type IN (
    'attendance_absent',
    'low_attendance',
    'fee_outstanding',
    'admission_welcome',
    'exam_result'
  )),
  title              TEXT NOT NULL,
  description        TEXT,
  status             TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'completed', 'dismissed')),
  due_at             TIMESTAMPTZ,
  -- Outcome of the optional WhatsApp send ('sent' | 'failed'); NULL
  -- when the rule has no template configured.
  message_status     TEXT CHECK (message_status IS NULL OR message_status IN ('sent', 'failed')),
  -- Structured trigger context rendered by the queue (percentage,
  -- outstanding amount, exam name, session date...).
  context            JSONB,
  completed_at       TIMESTAMPTZ,
  completed_by       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  -- The agent whose authoritative write triggered the automation.
  created_by         UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT automation_follow_ups_title_length CHECK (char_length(title) <= 200),
  CONSTRAINT automation_follow_ups_description_length
    CHECK (description IS NULL OR char_length(description) <= 1000),
  -- Account-safe composite FKs (same pattern as migration 044):
  -- a follow-up can only ever reference this account's rule/student.
  CONSTRAINT automation_follow_ups_rule_fk
    FOREIGN KEY (account_id, automation_rule_id)
    REFERENCES automation_rules(account_id, id) ON DELETE CASCADE,
  CONSTRAINT automation_follow_ups_admission_fk
    FOREIGN KEY (account_id, admission_id)
    REFERENCES admissions(account_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_automation_follow_ups_queue
  ON automation_follow_ups(account_id, status, created_at DESC);
-- Drives the "at most one OPEN follow-up per (rule, admission)" soft
-- dedupe on top of the execution-key uniqueness.
CREATE INDEX IF NOT EXISTS idx_automation_follow_ups_open_rule
  ON automation_follow_ups(account_id, automation_rule_id, admission_id)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_automation_follow_ups_admission
  ON automation_follow_ups(account_id, admission_id, created_at DESC);


ALTER TABLE automation_follow_ups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS automation_follow_ups_select ON automation_follow_ups;
CREATE POLICY automation_follow_ups_select ON automation_follow_ups FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS automation_follow_ups_insert ON automation_follow_ups;
CREATE POLICY automation_follow_ups_insert ON automation_follow_ups FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS automation_follow_ups_update ON automation_follow_ups;
CREATE POLICY automation_follow_ups_update ON automation_follow_ups FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS automation_follow_ups_delete ON automation_follow_ups;
CREATE POLICY automation_follow_ups_delete ON automation_follow_ups FOR DELETE
  USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at_automation_follow_ups ON automation_follow_ups;
CREATE TRIGGER set_updated_at_automation_follow_ups BEFORE UPDATE ON automation_follow_ups
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ===== AUTOMATION EXECUTIONS (append-oriented history) ==============
CREATE TABLE IF NOT EXISTS automation_executions (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  automation_rule_id UUID,
  admission_id       UUID NOT NULL,
  trigger_type       TEXT NOT NULL CHECK (trigger_type IN (
    'attendance_absent',
    'low_attendance',
    'fee_outstanding',
    'admission_welcome',
    'exam_result'
  )),
  -- Stable, authoritative-event-derived key. UNIQUE per account, so a
  -- repeated save of the same attendance/exam/admission event is
  -- rejected here first and can never duplicate work downstream.
  dedupe_key         TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'succeeded'
                     CHECK (status IN ('succeeded', 'failed')),
  context            JSONB,
  message_id         TEXT,
  error_message      TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT automation_executions_dedupe_unique UNIQUE (account_id, dedupe_key),
  CONSTRAINT automation_executions_dedupe_length CHECK (char_length(dedupe_key) <= 300),
  CONSTRAINT automation_executions_error_length
    CHECK (error_message IS NULL OR char_length(error_message) <= 1000),
  CONSTRAINT automation_executions_rule_fk
    FOREIGN KEY (account_id, automation_rule_id)
    REFERENCES automation_rules(account_id, id) ON DELETE CASCADE,
  CONSTRAINT automation_executions_admission_fk
    FOREIGN KEY (account_id, admission_id)
    REFERENCES admissions(account_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_automation_executions_admission
  ON automation_executions(account_id, admission_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_executions_trigger
  ON automation_executions(account_id, trigger_type, created_at DESC);

ALTER TABLE automation_executions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS automation_executions_select ON automation_executions;
CREATE POLICY automation_executions_select ON automation_executions FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS automation_executions_insert ON automation_executions;
CREATE POLICY automation_executions_insert ON automation_executions FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

-- Finalising the outcome fields of the CURRENT attempt is allowed;
-- history rows are never deleted or re-inserted.
DROP POLICY IF EXISTS automation_executions_update ON automation_executions;
CREATE POLICY automation_executions_update ON automation_executions FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

COMMENT ON TABLE automation_rules IS
  'Phase 10 smart follow-ups: one automation configuration per trigger type per account. Enabled flag, optional low-attendance threshold, optional approved WhatsApp template.';
COMMENT ON TABLE automation_follow_ups IS
  'Phase 10 smart follow-up queue: automation-created operational work per student (pending/completed/dismissed). Account-scoped with composite FKs to rules and admissions.';
COMMENT ON TABLE automation_executions IS
  'Phase 10 automation execution history. Append-oriented; UNIQUE(account_id, dedupe_key) makes triggers idempotent at the database level.';

-- ============================================================
-- End of migration
-- ============================================================
