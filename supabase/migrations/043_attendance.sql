-- ============================================================
-- 043_attendance.sql - Phase 5: Attendance foundation
-- ============================================================
-- This migration adds two tables:
--   * attendance_sessions - a per‑batch per‑date record for a session
--   * attendance_records - individual student marks for a session
--
-- Tenancy is enforced through the account_id column and the
-- `is_account_member(account_id)` helper used everywhere in the repo.
--
-- Note: this migration relies on the existing `is_account_member()`
-- function defined in migrations 017.
-- ============================================================

-- CREATE ENUM for status (present/absent/late)
DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'attendance_status') THEN
      CREATE TYPE attendance_status AS ENUM ('present', 'absent', 'late');
    END IF;
  END
$$;

-- ===== ATTN SESSION =================================================
CREATE TABLE IF NOT EXISTS attendance_sessions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  batch_id        UUID NOT NULL,
  attendance_date DATE NOT NULL,
  created_by      UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_attendance_session UNIQUE (account_id, batch_id, attendance_date),
  CONSTRAINT attendance_sessions_account_batch_fk
    FOREIGN KEY (account_id, batch_id)
    REFERENCES batches(account_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_attendance_sessions_account ON attendance_sessions(account_id);
CREATE INDEX IF NOT EXISTS idx_attendance_sessions_batch ON attendance_sessions(batch_id);
CREATE INDEX IF NOT EXISTS idx_attendance_sessions_date ON attendance_sessions(attendance_date);

-- RLS
ALTER TABLE attendance_sessions ENABLE ROW LEVEL SECURITY;

-- SELECT
DROP POLICY IF EXISTS attendance_sessions_select ON attendance_sessions;
CREATE POLICY attendance_sessions_select ON attendance_sessions FOR SELECT USING (is_account_member(account_id));

-- INSERT
DROP POLICY IF EXISTS attendance_sessions_insert ON attendance_sessions;
CREATE POLICY attendance_sessions_insert ON attendance_sessions FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

-- UPDATE
DROP POLICY IF EXISTS attendance_sessions_update ON attendance_sessions;
CREATE POLICY attendance_sessions_update ON attendance_sessions FOR UPDATE USING (is_account_member(account_id, 'agent')) WITH CHECK (is_account_member(account_id, 'agent'));

-- DELETE
DROP POLICY IF EXISTS attendance_sessions_delete ON attendance_sessions;
CREATE POLICY attendance_sessions_delete ON attendance_sessions FOR DELETE USING (is_account_member(account_id, 'agent'));

-- Trigger to keep updated_at
DROP TRIGGER IF EXISTS set_updated_at_attendance_sessions ON attendance_sessions;
CREATE TRIGGER set_updated_at_attendance_sessions BEFORE UPDATE ON attendance_sessions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ===== ATTN RECORD =================================================
CREATE TABLE IF NOT EXISTS attendance_records (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  session_id        UUID NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
  admission_id      UUID NOT NULL,
  status           attendance_status NOT NULL,
  marked_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_attendance_record UNIQUE (account_id, session_id, admission_id),
  CONSTRAINT attendance_records_account_admission_fk
    FOREIGN KEY (account_id, admission_id)
    REFERENCES admissions(account_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_attendance_records_session ON attendance_records(session_id);
CREATE INDEX IF NOT EXISTS idx_attendance_records_admission ON attendance_records(admission_id);

ALTER TABLE attendance_records ENABLE ROW LEVEL SECURITY;

-- SELECT
DROP POLICY IF EXISTS attendance_records_select ON attendance_records;
CREATE POLICY attendance_records_select ON attendance_records FOR SELECT USING (is_account_member(account_id));

-- INSERT
DROP POLICY IF EXISTS attendance_records_insert ON attendance_records;
CREATE POLICY attendance_records_insert ON attendance_records FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

-- UPDATE
DROP POLICY IF EXISTS attendance_records_update ON attendance_records;
CREATE POLICY attendance_records_update ON attendance_records FOR UPDATE USING (is_account_member(account_id, 'agent')) WITH CHECK (is_account_member(account_id, 'agent'));

-- DELETE
DROP POLICY IF EXISTS attendance_records_delete ON attendance_records;
CREATE POLICY attendance_records_delete ON attendance_records FOR DELETE USING (is_account_member(account_id, 'agent'));

-- Trigger to keep updated_at
DROP TRIGGER IF EXISTS set_updated_at_attendance_records ON attendance_records;
CREATE TRIGGER set_updated_at_attendance_records BEFORE UPDATE ON attendance_records
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ============================================================
-- End of migration
-- ============================================================