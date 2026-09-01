-- ============================================================
-- 044_payments.sql - Phase 6: Fees & Payments foundation
-- ============================================================
-- Adds a per-student payment LEDGER on top of the existing
-- admissions fee columns (migration 042):
--
--   * payments            — one row per receipt of money against an
--                           admission (partial payments supported)
--   * record_student_payment() — SECURITY INVOKER RPC that inserts
--                           the ledger row AND updates the admission's
--                           denormalised amount_paid / payment_status /
--                           payment_date in ONE statement-level
--                           transaction, serialised by a FOR UPDATE row
--                           lock so two concurrent receptionists can
--                           never push amount_paid past total_fee.
--
-- Tenancy follows the exact repo pattern (migrations 042/043):
-- every row carries account_id, RLS uses is_account_member(), and the
-- (account_id, admission_id) COMPOSITE foreign key guarantees a
-- payment can only ever be attached to an admission owned by the same
-- account — cross-account references are impossible at the database
-- level regardless of what the client sends.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ===== PAYMENTS LEDGER =============================================
CREATE TABLE IF NOT EXISTS payments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  admission_id     UUID NOT NULL,
  -- Money mirrors admissions.total_fee / amount_paid exactly:
  -- NUMERIC(12,2), never floats.
  amount           NUMERIC(12,2) NOT NULL,
  payment_date     DATE NOT NULL,
  payment_method   TEXT NOT NULL,
  reference_number TEXT,
  notes            TEXT,
  created_by       UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payments_amount_positive CHECK (amount > 0),
  CONSTRAINT payments_method_check CHECK (payment_method IN (
    'cash', 'upi', 'bank_transfer', 'card', 'other'
  )),
  CONSTRAINT payments_reference_length
    CHECK (reference_number IS NULL OR char_length(reference_number) <= 200),
  CONSTRAINT payments_notes_length
    CHECK (notes IS NULL OR char_length(notes) <= 5000),
  -- Account-safe composite FK (same pattern as migration 042):
  -- a payment cannot reference another account's admission.
  CONSTRAINT payments_account_admission_fk
    FOREIGN KEY (account_id, admission_id)
    REFERENCES admissions(account_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_payments_account
  ON payments(account_id);
CREATE INDEX IF NOT EXISTS idx_payments_admission
  ON payments(account_id, admission_id, payment_date);
CREATE INDEX IF NOT EXISTS idx_payments_date
  ON payments(payment_date);

ALTER TABLE payments ENABLE ROW LEVEL SECURITY;

-- SELECT
DROP POLICY IF EXISTS payments_select ON payments;
CREATE POLICY payments_select ON payments FOR SELECT
  USING (is_account_member(account_id));

-- INSERT
DROP POLICY IF EXISTS payments_insert ON payments;
CREATE POLICY payments_insert ON payments FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

-- UPDATE
DROP POLICY IF EXISTS payments_update ON payments;
CREATE POLICY payments_update ON payments FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

-- DELETE
DROP POLICY IF EXISTS payments_delete ON payments;
CREATE POLICY payments_delete ON payments FOR DELETE
  USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at_payments ON payments;
CREATE TRIGGER set_updated_at_payments BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE payments IS
  'Phase 6 fees ledger: one row per receipt of money against an admission. Account-scoped; the composite FK guarantees same-account references. admissions.amount_paid stays the denormalised aggregate, kept in sync by record_student_payment().';

-- ============================================================
-- record_student_payment — atomic "insert receipt + update
-- admission aggregate" write.
--
-- SECURITY INVOKER on purpose: every statement inside still runs
-- under the caller's RLS policies (admissions SELECT/UPDATE and
-- payments INSERT all require at least 'agent'), so the database
-- re-checks membership even though the service layer already did.
--
-- Error contract — the service layer maps these exact messages onto
-- HTTP statuses:
--   INVALID_AMOUNT        -> 400 (validated client-side first)
--   INVALID_PAYMENT_METHOD-> 400 (validated client-side first)
--   ADMISSION_NOT_FOUND   -> 404 (unknown OR foreign admission)
--   ADMISSION_CANCELLED   -> 409
--   OVERPAYMENT           -> 409
--
-- Concurrency: SELECT ... FOR UPDATE takes a row lock on the
-- admission, so concurrent calls serialise and the overpayment
-- guard always sees the committed amount_paid — the race where two
-- simultaneous partial payments both pass validation cannot happen.
-- ============================================================
CREATE OR REPLACE FUNCTION public.record_student_payment(
  p_account_id       UUID,
  p_admission_id     UUID,
  p_amount           NUMERIC,
  p_payment_method   TEXT,
  p_payment_date     DATE,
  p_reference_number TEXT DEFAULT NULL,
  p_notes            TEXT DEFAULT NULL
)
RETURNS JSONB  -- the inserted payments row, for immediate UI display
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_status      TEXT;
  v_total_fee   NUMERIC(12,2);
  v_amount_paid NUMERIC(12,2);
  v_new_paid    NUMERIC(12,2);
  v_payment     payments%ROWTYPE;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;

  IF p_payment_method IS NULL OR p_payment_method NOT IN
     ('cash', 'upi', 'bank_transfer', 'card', 'other') THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_METHOD';
  END IF;

  -- Lock the admission row: serialises concurrent payments and makes
  -- the balance check below race-free.
  SELECT status, total_fee, amount_paid
    INTO v_status, v_total_fee, v_amount_paid
    FROM admissions
   WHERE account_id = p_account_id
     AND id = p_admission_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ADMISSION_NOT_FOUND';
  END IF;

  IF v_status = 'cancelled' THEN
    RAISE EXCEPTION 'ADMISSION_CANCELLED';
  END IF;

  v_new_paid := v_amount_paid + p_amount;

  -- Mirrors admissions_amount_paid_lte_total (migration 042): the
  -- ledger can never collect more than the agreed total fee.
  IF v_new_paid > v_total_fee THEN
    RAISE EXCEPTION 'OVERPAYMENT';
  END IF;

  INSERT INTO payments (
    account_id, admission_id, amount, payment_date,
    payment_method, reference_number, notes, created_by
  )
  VALUES (
    p_account_id, p_admission_id, p_amount, p_payment_date,
    p_payment_method, p_reference_number, p_notes, auth.uid()
  )
  RETURNING * INTO v_payment;

  UPDATE admissions
     SET amount_paid       = v_new_paid,
         payment_status    = CASE
                               WHEN v_new_paid >= v_total_fee THEN 'paid'
                               ELSE 'partial'
                             END,
         payment_date      = p_payment_date,
         payment_reference =
           COALESCE(NULLIF(TRIM(COALESCE(p_reference_number, '')), ''),
                    payment_reference),
         updated_at        = NOW()
   WHERE account_id = p_account_id
     AND id = p_admission_id;

  RETURN to_jsonb(v_payment);
END;
$$;

COMMENT ON FUNCTION public.record_student_payment(UUID, UUID, NUMERIC, TEXT, DATE, TEXT, TEXT) IS
  'Phase 6: atomically insert one payments ledger row and refresh the admission''s amount_paid / payment_status / payment_date. Raises INVALID_AMOUNT / INVALID_PAYMENT_METHOD / ADMISSION_NOT_FOUND / ADMISSION_CANCELLED / OVERPAYMENT.';

-- ============================================================
-- End of migration
-- ============================================================