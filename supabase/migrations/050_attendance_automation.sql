-- ============================================================
-- 050_attendance_automation.sql - Phase 15: automated attendance
-- and student engagement.
--
-- Purely additive and idempotent; existing attendance data stays
-- valid. Adds:
--
--   1. attendance_sessions.status ('active' | 'finalized') plus
--      finalized_at / finalized_by - the authoritative completion
--      point for a session. Existing rows default to 'active'.
--
--   2. attendance_records.source ('staff' | 'whatsapp') - lets
--      automated student responses be traced without a separate
--      audit table. Existing rows default to 'staff'.
--
--   3. attendance_requests - ONE row per (account, scheduled_class,
--      admission) whose UNIQUE constraint is the database-level
--      idempotency boundary for WhatsApp attendance requests:
--      cron replays, retries and overlapping runs can never resend.
--
--   4. UNIQUE(account_id, id) on scheduled_classes so
--      attendance_requests can reference the class through the same
--      account-scoped composite-FK pattern used by migrations
--      041/042/048 (cross-tenant references are impossible).
--
-- "Pending" needs no new status: a student without an
-- attendance_records row IS pending. Non-response can never become
-- absent automatically.
--
-- Tenancy + integrity follow the exact repo pattern: account_id on
-- every row, is_account_member() RLS, composite FKs.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Session lifecycle
-- ------------------------------------------------------------
ALTER TABLE attendance_sessions
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'finalized'));
ALTER TABLE attendance_sessions
  ADD COLUMN IF NOT EXISTS finalized_at TIMESTAMPTZ;
ALTER TABLE attendance_sessions
  ADD COLUMN IF NOT EXISTS finalized_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

-- ------------------------------------------------------------
-- 2. Record source
-- ------------------------------------------------------------
ALTER TABLE attendance_records
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'staff'
    CHECK (source IN ('staff', 'whatsapp'));

-- ------------------------------------------------------------
-- 4. FK-target unique key on scheduled_classes (needed by 3)
-- ------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_classes_account_id
  ON scheduled_classes(account_id, id);

-- ------------------------------------------------------------
-- 3. Attendance request idempotency table
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendance_requests (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  scheduled_class_id UUID NOT NULL,
  admission_id       UUID NOT NULL,
  conversation_id    UUID,
  message_id         TEXT,
  status             TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'sent', 'failed', 'expired')),
  error              TEXT,
  sent_at            TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- One attendance request per (account, class, student) - replays
  -- of the same request are impossible at the database level.
  CONSTRAINT attendance_requests_unique_per_student
    UNIQUE (account_id, scheduled_class_id, admission_id),
  -- Same-account references: the class and the admission must belong
  -- to the same account as the request.
  CONSTRAINT attendance_requests_account_class_fk
    FOREIGN KEY (account_id, scheduled_class_id)
    REFERENCES scheduled_classes(account_id, id) ON DELETE CASCADE,
  CONSTRAINT attendance_requests_account_admission_fk
    FOREIGN KEY (account_id, admission_id)
    REFERENCES admissions(account_id, id) ON DELETE CASCADE,
  CONSTRAINT attendance_requests_conversation_fk
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL
);

-- Common queries: per-class request sweep (cron) and status filtering.
CREATE INDEX IF NOT EXISTS idx_attendance_requests_class
  ON attendance_requests(account_id, scheduled_class_id);
CREATE INDEX IF NOT EXISTS idx_attendance_requests_status
  ON attendance_requests(account_id, status);

ALTER TABLE attendance_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS attendance_requests_select ON attendance_requests;
CREATE POLICY attendance_requests_select ON attendance_requests FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS attendance_requests_insert ON attendance_requests;
CREATE POLICY attendance_requests_insert ON attendance_requests FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS attendance_requests_update ON attendance_requests;
CREATE POLICY attendance_requests_update ON attendance_requests FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS attendance_requests_delete ON attendance_requests;
CREATE POLICY attendance_requests_delete ON attendance_requests FOR DELETE
  USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at_attendance_requests ON attendance_requests;
CREATE TRIGGER set_updated_at_attendance_requests BEFORE UPDATE ON attendance_requests
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE attendance_requests IS
  'Phase 15: one WhatsApp attendance request per (account, scheduled class, admission). UNIQUE(account_id, scheduled_class_id, admission_id) is the idempotency boundary that makes cron replays and retries safe.';

-- ============================================================
-- End of migration
-- ============================================================

