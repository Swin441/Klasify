-- ============================================================
-- 048_schedule.sql - Phase 14: Class schedule & daily operations
--
-- Adds a single account-scoped entity that represents one scheduled
-- class/session for a batch:
--
--   scheduled_classes - a dated, time-bounded class instance (batch,
--                       date, start/end time, optional title/subject/
--                       topic/instructor/notes, a status lifecycle).
--
-- The generic operational hierarchy is Course -> Batch -> Classes.
-- There is NO dependency on an exam: scheduled classes attach to a
-- batch directly. Exams/qualification targets remain optional metadata
-- and are never required for scheduling.
--
-- ATTENDANCE INTEGRATION
-- ----------------------
-- `attendance_session_id` is an OPTIONAL, nullable link to the
-- existing attendance_sessions table (migration 043) set once
-- attendance starts for this class. It is a convenience link only -
-- the existing manual attendance flows (roster by batch+date) are
-- untouched and keep working. The composite FK guarantees the linked
-- session belongs to the SAME account as the class.
--
-- Tenancy + integrity follow the exact repo pattern (migrations
-- 041-047): every row carries account_id, RLS uses the
-- is_account_member() helper, and composite foreign keys guarantee
-- same-account references at the database level. Idempotent.
-- ============================================================

-- FK-target unique key so scheduled_classes can enforce a same-account
-- attendance_session_id reference (pattern from migrations 041/042).
-- It MUST be created BEFORE the composite FK below: PostgreSQL
-- validates the referenced unique index at FK creation time, so this
-- statement placed after the table would fail on a clean replay.
CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_sessions_account_id
  ON attendance_sessions(account_id, id);

CREATE TABLE IF NOT EXISTS scheduled_classes (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id           UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  batch_id             UUID NOT NULL,
  class_date           DATE NOT NULL,
  start_time           TIME NOT NULL,
  end_time             TIME NOT NULL,
  title                TEXT,
  subject              TEXT,
  topic                TEXT,
  instructor           TEXT,
  notes                TEXT,
  status               TEXT NOT NULL DEFAULT 'scheduled'
                       CHECK (status IN ('scheduled', 'completed', 'cancelled')),
  attendance_session_id UUID,
  created_by           UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Same-account batch reference (batches(account_id, id) unique key
  -- already exists from migration 042).
  CONSTRAINT scheduled_classes_account_batch_fk
    FOREIGN KEY (account_id, batch_id)
    REFERENCES batches(account_id, id) ON DELETE CASCADE,
  -- Same-account attendance session link; cleared if the session is
  -- ever deleted (we never cascade into attendance).
  CONSTRAINT scheduled_classes_account_session_fk
    FOREIGN KEY (account_id, attendance_session_id)
    REFERENCES attendance_sessions(account_id, id) ON DELETE SET NULL,
  -- A class must not run backwards in time.
  CONSTRAINT scheduled_classes_time_order CHECK (end_time > start_time),
  -- Optional text bounds (mirrored by src/lib/schedule/validation.ts).
  CONSTRAINT scheduled_classes_title_length
    CHECK (title IS NULL OR char_length(title) <= 200),
  CONSTRAINT scheduled_classes_subject_length
    CHECK (subject IS NULL OR char_length(subject) <= 200),
  CONSTRAINT scheduled_classes_topic_length
    CHECK (topic IS NULL OR char_length(topic) <= 200),
  CONSTRAINT scheduled_classes_instructor_length
    CHECK (instructor IS NULL OR char_length(instructor) <= 200),
  CONSTRAINT scheduled_classes_notes_length
    CHECK (notes IS NULL OR char_length(notes) <= 2000),
  -- Prevent accidental exact duplicates (e.g. a double-submitted
  -- recurring expansion landing on the same batch/date/time).
  CONSTRAINT scheduled_classes_unique_instance
    UNIQUE (account_id, batch_id, class_date, start_time)
);

-- Common query indexes (Today's classes, batch schedule, upcoming).
CREATE INDEX IF NOT EXISTS idx_scheduled_classes_account
  ON scheduled_classes(account_id);
CREATE INDEX IF NOT EXISTS idx_scheduled_classes_batch
  ON scheduled_classes(batch_id);
CREATE INDEX IF NOT EXISTS idx_scheduled_classes_date
  ON scheduled_classes(class_date);
CREATE INDEX IF NOT EXISTS idx_scheduled_classes_account_date
  ON scheduled_classes(account_id, class_date);
CREATE INDEX IF NOT EXISTS idx_scheduled_classes_account_batch_date
  ON scheduled_classes(account_id, batch_id, class_date);
CREATE INDEX IF NOT EXISTS idx_scheduled_classes_account_date_time
  ON scheduled_classes(account_id, class_date, start_time);

ALTER TABLE scheduled_classes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS scheduled_classes_select ON scheduled_classes;
CREATE POLICY scheduled_classes_select ON scheduled_classes FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS scheduled_classes_insert ON scheduled_classes;
CREATE POLICY scheduled_classes_insert ON scheduled_classes FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS scheduled_classes_update ON scheduled_classes;
CREATE POLICY scheduled_classes_update ON scheduled_classes FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS scheduled_classes_delete ON scheduled_classes;
CREATE POLICY scheduled_classes_delete ON scheduled_classes FOR DELETE
  USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at_scheduled_classes ON scheduled_classes;
CREATE TRIGGER set_updated_at_scheduled_classes BEFORE UPDATE ON scheduled_classes
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE scheduled_classes IS
  'Phase 14: one scheduled class/session for a batch. Generic Course -> Batch -> Class hierarchy; no exam dependency. attendance_session_id optionally links to an existing attendance session once attendance starts.';

-- ============================================================
-- End of migration
-- ============================================================
