-- ============================================================
-- 045_exams_results.sql - Phase 7: Exam & Results foundation
-- ============================================================
-- Operational exam management for batches, distinct from the
-- coaching CATALOG `exams` table (migration 041), which lists
-- qualification targets (NEET/JEE-style). This migration adds:
--
--   exam_events          - a test event assigned to one batch
--   exam_event_subjects  - subjects/components + maximum marks
--   exam_event_results   - one row per student per exam (absent
--                          flag + authoritative totals)
--   exam_event_marks     - per-subject marks for present students
--
-- Tenancy follows the exact repo pattern (migrations 041-044):
-- every row carries account_id, RLS uses is_account_member(), and
-- COMPOSITE foreign keys guarantee same-account references at the
-- database level.
--
-- Business invariants enforced by the database:
--   * one result per student per exam (UNIQUE)
--   * one mark per subject per result (UNIQUE)
--   * absent results carry no total_obtained; present ones must
--   * marks are never negative; maximum marks are always positive
--
-- Idempotent - safe to run multiple times.
-- ============================================================

-- ===== EXAM EVENTS ==================================================
CREATE TABLE IF NOT EXISTS exam_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  batch_id    UUID NOT NULL,
  name        TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  exam_date   DATE NOT NULL,
  status      TEXT NOT NULL DEFAULT 'scheduled'
              CHECK (status IN ('scheduled', 'completed', 'cancelled')),
  created_by  UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- One exam event per batch/date/name keeps accidental duplicates
  -- out while allowing legit series ("Weekly Test 1/2").
  CONSTRAINT exam_events_account_batch_date_name_unique
    UNIQUE (account_id, batch_id, exam_date, name),
  CONSTRAINT exam_events_account_batch_fk FOREIGN KEY (account_id, batch_id)
    REFERENCES batches(account_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_exam_events_account ON exam_events(account_id);
CREATE INDEX IF NOT EXISTS idx_exam_events_batch ON exam_events(batch_id);
CREATE INDEX IF NOT EXISTS idx_exam_events_date ON exam_events(exam_date);

-- FK-target unique key for composite cross-account FKs from children
-- (pattern from migration 042).
CREATE UNIQUE INDEX IF NOT EXISTS idx_exam_events_account_id
  ON exam_events(account_id, id);

ALTER TABLE exam_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS exam_events_select ON exam_events;
CREATE POLICY exam_events_select ON exam_events FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS exam_events_insert ON exam_events;
CREATE POLICY exam_events_insert ON exam_events FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS exam_events_update ON exam_events;
CREATE POLICY exam_events_update ON exam_events FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS exam_events_delete ON exam_events;
CREATE POLICY exam_events_delete ON exam_events FOR DELETE
  USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at_exam_events ON exam_events;
CREATE TRIGGER set_updated_at_exam_events BEFORE UPDATE ON exam_events
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE exam_events IS
  'Phase 7 operational exam events assigned to a batch. Distinct from the coaching catalog exams table (041). Account-scoped via composite FK to batches.';

-- ===== EXAM SUBJECTS ================================================
CREATE TABLE IF NOT EXISTS exam_event_subjects (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  exam_id        UUID NOT NULL,
  name           TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  maximum_marks  NUMERIC(6,2) NOT NULL CHECK (maximum_marks > 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exam_event_subjects_account_exam_fk FOREIGN KEY (account_id, exam_id)
    REFERENCES exam_events(account_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_exam_event_subjects_account
  ON exam_event_subjects(account_id);
CREATE INDEX IF NOT EXISTS idx_exam_event_subjects_exam
  ON exam_event_subjects(exam_id);

-- One subject name may appear only once per exam (case-insensitive).
CREATE UNIQUE INDEX IF NOT EXISTS exam_event_subjects_exam_name_unique
  ON exam_event_subjects(exam_id, LOWER(name));

-- FK-target unique key for the composite cross-account FK from marks.
CREATE UNIQUE INDEX IF NOT EXISTS idx_exam_event_subjects_account_id
  ON exam_event_subjects(account_id, id);

ALTER TABLE exam_event_subjects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS exam_event_subjects_select ON exam_event_subjects;
CREATE POLICY exam_event_subjects_select ON exam_event_subjects FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS exam_event_subjects_insert ON exam_event_subjects;
CREATE POLICY exam_event_subjects_insert ON exam_event_subjects FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS exam_event_subjects_update ON exam_event_subjects;
CREATE POLICY exam_event_subjects_update ON exam_event_subjects FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS exam_event_subjects_delete ON exam_event_subjects;
CREATE POLICY exam_event_subjects_delete ON exam_event_subjects FOR DELETE
  USING (is_account_member(account_id, 'agent'));

COMMENT ON TABLE exam_event_subjects IS
  'Subjects of one exam event with their maximum marks. Cross-exam subject injection is impossible: marks must reference (account_id, exam_subject_id) and the composite FK pins the subject to its exam''s account.';

-- ===== EXAM RESULTS =================================================
-- One row per student per exam. total_obtained / total_maximum are
-- the AUTHORITATIVE totals maintained by the service layer at save
-- time, so history views never re-derive money-grade math client-side.
CREATE TABLE IF NOT EXISTS exam_event_results (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  exam_id         UUID NOT NULL,
  admission_id    UUID NOT NULL,
  absent          BOOLEAN NOT NULL DEFAULT false,
  total_obtained  NUMERIC(8,2),
  total_maximum   NUMERIC(8,2) NOT NULL CHECK (total_maximum >= 0),
  entered_by      UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Absent students have no obtained score; present students must
  -- have one (zero is a valid score, NULL is not).
  CONSTRAINT exam_event_results_absent_totals_check CHECK (
    (absent AND total_obtained IS NULL) OR
    (NOT absent AND total_obtained IS NOT NULL)
  ),
  CONSTRAINT exam_event_results_total_obtained_non_negative
    CHECK (total_obtained IS NULL OR total_obtained >= 0),
  CONSTRAINT exam_event_results_account_exam_fk FOREIGN KEY (account_id, exam_id)
    REFERENCES exam_events(account_id, id) ON DELETE CASCADE,
  CONSTRAINT exam_event_results_account_admission_fk FOREIGN KEY (account_id, admission_id)
    REFERENCES admissions(account_id, id) ON DELETE CASCADE,
  -- Duplicate results for the same student/exam are impossible.
  CONSTRAINT exam_event_results_unique UNIQUE (account_id, exam_id, admission_id)
);

CREATE INDEX IF NOT EXISTS idx_exam_event_results_account
  ON exam_event_results(account_id);
CREATE INDEX IF NOT EXISTS idx_exam_event_results_exam
  ON exam_event_results(exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_event_results_admission
  ON exam_event_results(admission_id);

-- FK-target unique key for the composite cross-account FK from marks.
CREATE UNIQUE INDEX IF NOT EXISTS idx_exam_event_results_account_id
  ON exam_event_results(account_id, id);

ALTER TABLE exam_event_results ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS exam_event_results_select ON exam_event_results;
CREATE POLICY exam_event_results_select ON exam_event_results FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS exam_event_results_insert ON exam_event_results;
CREATE POLICY exam_event_results_insert ON exam_event_results FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS exam_event_results_update ON exam_event_results;
CREATE POLICY exam_event_results_update ON exam_event_results FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS exam_event_results_delete ON exam_event_results;
CREATE POLICY exam_event_results_delete ON exam_event_results FOR DELETE
  USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at_exam_event_results ON exam_event_results;
CREATE TRIGGER set_updated_at_exam_event_results BEFORE UPDATE ON exam_event_results
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE exam_event_results IS
  'Phase 7: one result per student per exam event. The UNIQUE(account_id, exam_id, admission_id) constraint makes duplicate results impossible; the composite FKs guarantee same-account exam and admission references.';

-- ===== EXAM MARKS ===================================================
-- Per-subject marks for present students. The composite FKs make
-- cross-account and cross-exam subject injection impossible: a mark
-- can only reference a subject that belongs to the same account, and
-- the result's UNIQUE(account_id, exam_id, admission_id) pins it to
-- exactly one exam.
CREATE TABLE IF NOT EXISTS exam_event_marks (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  result_id        UUID NOT NULL,
  exam_subject_id  UUID NOT NULL,
  marks_obtained   NUMERIC(6,2) NOT NULL CHECK (marks_obtained >= 0),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exam_event_marks_account_result_fk FOREIGN KEY (account_id, result_id)
    REFERENCES exam_event_results(account_id, id) ON DELETE CASCADE,
  CONSTRAINT exam_event_marks_account_subject_fk FOREIGN KEY (account_id, exam_subject_id)
    REFERENCES exam_event_subjects(account_id, id) ON DELETE CASCADE,
  -- Duplicate subject entries within one student's result are impossible.
  CONSTRAINT exam_event_marks_result_subject_unique UNIQUE (result_id, exam_subject_id)
);

CREATE INDEX IF NOT EXISTS idx_exam_event_marks_account
  ON exam_event_marks(account_id);
CREATE INDEX IF NOT EXISTS idx_exam_event_marks_result
  ON exam_event_marks(result_id);
CREATE INDEX IF NOT EXISTS idx_exam_event_marks_subject
  ON exam_event_marks(exam_subject_id);

ALTER TABLE exam_event_marks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS exam_event_marks_select ON exam_event_marks;
CREATE POLICY exam_event_marks_select ON exam_event_marks FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS exam_event_marks_insert ON exam_event_marks;
CREATE POLICY exam_event_marks_insert ON exam_event_marks FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS exam_event_marks_update ON exam_event_marks;
CREATE POLICY exam_event_marks_update ON exam_event_marks FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS exam_event_marks_delete ON exam_event_marks;
CREATE POLICY exam_event_marks_delete ON exam_event_marks FOR DELETE
  USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at_exam_event_marks ON exam_event_marks;
CREATE TRIGGER set_updated_at_exam_event_marks BEFORE UPDATE ON exam_event_marks
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE exam_event_marks IS
  'Phase 7: per-subject marks for one student''s exam result. UNIQUE(result_id, exam_subject_id) prevents duplicate subject entries; absent students have no rows here.';

-- ============================================================
-- End of migration
-- ============================================================