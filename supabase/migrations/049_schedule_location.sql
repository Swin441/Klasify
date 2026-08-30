-- ============================================================
-- 049_schedule_location.sql - Phase 14 completion: optional
-- room/location label for scheduled classes.
--
-- A simple class must be creatable with an optional room/location
-- (e.g. "Room 2", "Online"). The column is nullable free-form text
-- bounded to 200 chars, mirrored by SCHEDULE_TEXT_MAX in
-- src/lib/schedule/validation.ts.
--
-- Purely additive and idempotent: no existing rows are touched and no
-- exam/staff-resource coupling is introduced. Small institutes can
-- ignore the field entirely.
-- ============================================================

ALTER TABLE scheduled_classes ADD COLUMN IF NOT EXISTS location TEXT;

-- Text bound mirrored by validation.ts. PostgreSQL has no
-- "ADD CONSTRAINT IF NOT EXISTS", so guard via pg_constraint
-- (pattern from migration 013).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'scheduled_classes_location_length'
      AND conrelid = 'scheduled_classes'::regclass
  ) THEN
    ALTER TABLE scheduled_classes
      ADD CONSTRAINT scheduled_classes_location_length
      CHECK (location IS NULL OR char_length(location) <= 200);
  END IF;
END $$;

COMMENT ON COLUMN scheduled_classes.location IS
  'Phase 14 completion: optional room/location label for the class (e.g. Room 2, Online).';

-- ============================================================
-- End of migration
-- ============================================================