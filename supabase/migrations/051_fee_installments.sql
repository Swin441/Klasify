-- ============================================================
-- 051_fee_installments.sql — Phase 2A fee installment architecture
--
-- Adds the installment plan and payment allocation domain on top
-- of the existing payments ledger (migration 044) and admissions
-- fee columns (migration 042):
--
--   fee_installments     — one row per scheduled payment obligation
--                          (amount, due_date, maintained amount_paid)
--   payment_allocations  — canonical record of how each payment is
--                          distributed across installments
--   record_installment_payment() — atomic RPC for installment-aware
--                          payment recording
--
-- Financial truth model:
--   payments              = canonical ledger of money received
--   payment_allocations   = canonical record of distribution
--   fee_installments.amount_paid = maintained transactional state
--   admissions.amount_paid = maintained aggregate for compatibility
--
-- Tenancy follows the exact repo pattern (migrations 042/044/046):
-- every row carries account_id, RLS uses is_account_member(), and
-- composite foreign keys enforce account isolation at the database
-- level.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ============================================================
-- FEE INSTALLMENTS
--
-- One row per scheduled payment obligation for an admission.
-- amount_paid is maintained transactional state derived from
-- payment_allocations — it is NOT the accounting source of truth.
-- ============================================================
CREATE TABLE IF NOT EXISTS fee_installments (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  admission_id        UUID NOT NULL,
  installment_number  INTEGER NOT NULL,
  amount              NUMERIC(12,2) NOT NULL,
  due_date            DATE NOT NULL,
  amount_paid         NUMERIC(12,2) NOT NULL DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'pending',
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fee_installments_account_admission_number_unique
    UNIQUE (account_id, admission_id, installment_number),
  CONSTRAINT fee_installments_amount_positive
    CHECK (amount > 0),
  CONSTRAINT fee_installments_amount_paid_bounds
    CHECK (amount_paid >= 0 AND amount_paid <= amount),
  CONSTRAINT fee_installments_status_check
    CHECK (status IN ('pending', 'partial', 'paid', 'overdue')),
  CONSTRAINT fee_installments_account_admission_fk
    FOREIGN KEY (account_id, admission_id)
    REFERENCES admissions(account_id, id)
    ON DELETE CASCADE
);

-- Composite FK target required by payment_allocations(account_id, payment_id).
-- payments has a UUID primary key, but the account-scoped composite FK
-- needs a matching unique target to enforce tenant isolation.
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_account_id
  ON payments(account_id, id);

-- Composite FK target required by payment_allocations(account_id, installment_id).
-- The index must be created after fee_installments exists.
CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_installments_account_id
  ON fee_installments(account_id, id);

CREATE INDEX IF NOT EXISTS idx_fee_installments_account
  ON fee_installments(account_id);
CREATE INDEX IF NOT EXISTS idx_fee_installments_admission
  ON fee_installments(account_id, admission_id, due_date);
CREATE INDEX IF NOT EXISTS idx_fee_installments_status
  ON fee_installments(account_id, status) WHERE status != 'paid';

ALTER TABLE fee_installments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fee_installments_select ON fee_installments;
CREATE POLICY fee_installments_select ON fee_installments FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS fee_installments_insert ON fee_installments;
CREATE POLICY fee_installments_insert ON fee_installments FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS fee_installments_update ON fee_installments;
CREATE POLICY fee_installments_update ON fee_installments FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS fee_installments_delete ON fee_installments;
CREATE POLICY fee_installments_delete ON fee_installments FOR DELETE
  USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at ON fee_installments;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON fee_installments
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ============================================================
-- PAYMENT ALLOCATIONS
--
-- Canonical record of how a payment is distributed across
-- installments. This is the accounting source of truth for
-- distribution — never inferred from payment ordering.
--
-- A payment may allocate to multiple installments (one-to-many).
-- Legacy payments may have zero allocations (backward compatible).
-- ============================================================
CREATE TABLE IF NOT EXISTS payment_allocations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  payment_id      UUID NOT NULL,
  installment_id  UUID NOT NULL,
  amount          NUMERIC(12,2) NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payment_allocations_payment_installment_unique
    UNIQUE (payment_id, installment_id),
  CONSTRAINT payment_allocations_amount_positive
    CHECK (amount > 0),
  CONSTRAINT payment_allocations_account_payment_fk
    FOREIGN KEY (account_id, payment_id)
    REFERENCES payments(account_id, id)
    ON DELETE CASCADE,
  CONSTRAINT payment_allocations_account_installment_fk
    FOREIGN KEY (account_id, installment_id)
    REFERENCES fee_installments(account_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_payment_allocations_account
  ON payment_allocations(account_id);
CREATE INDEX IF NOT EXISTS idx_payment_allocations_payment
  ON payment_allocations(account_id, payment_id);
CREATE INDEX IF NOT EXISTS idx_payment_allocations_installment
  ON payment_allocations(account_id, installment_id);

ALTER TABLE payment_allocations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS payment_allocations_select ON payment_allocations;
CREATE POLICY payment_allocations_select ON payment_allocations FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS payment_allocations_insert ON payment_allocations;
CREATE POLICY payment_allocations_insert ON payment_allocations FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS payment_allocations_update ON payment_allocations;
CREATE POLICY payment_allocations_update ON payment_allocations FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS payment_allocations_delete ON payment_allocations;
CREATE POLICY payment_allocations_delete ON payment_allocations FOR DELETE
  USING (is_account_member(account_id, 'agent'));

-- ============================================================
-- RECORD INSTALLMENT PAYMENT — ATOMIC RPC
--
-- Records a payment and distributes it across installments in ONE
-- atomic database transaction. This is the authoritative financial
-- transaction boundary for installment-aware payments.
--
-- Locking strategy (deadlock prevention):
--   1. Lock admission row first (serializes all payment recording)
--   2. Lock installment rows second (ascending ID order)
--
-- Error codes (mapped by the service layer):
--   INVALID_AMOUNT              -> 400
--   INVALID_PAYMENT_METHOD      -> 400
--   INVALID_ALLOCATION          -> 400
--   ADMISSION_NOT_FOUND         -> 404
--   ADMISSION_CANCELLED         -> 409
--   INSTALLMENT_NOT_FOUND       -> 404
--   INSTALLMENT_FOREIGN         -> 409
--   ALLOCATION_EXCEEDS_PAYMENT  -> 409
--   ALLOCATION_EXCEEDS_INSTALLMENT -> 409
--   OVERPAYMENT                 -> 409
-- ============================================================
CREATE OR REPLACE FUNCTION public.record_installment_payment(
  p_account_id       UUID,
  p_admission_id     UUID,
  p_amount           NUMERIC,
  p_payment_method   TEXT,
  p_payment_date     DATE,
  p_reference_number TEXT DEFAULT NULL,
  p_notes            TEXT DEFAULT NULL,
  p_allocations      JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_status          TEXT;
  v_total_fee       NUMERIC(12,2);
  v_amount_paid     NUMERIC(12,2);
  v_new_paid        NUMERIC(12,2);
  v_payment_id      UUID;
  v_allocation      JSONB;
  v_installment_id  UUID;
  v_alloc_amount    NUMERIC(12,2);
  v_inst_amount     NUMERIC(12,2);
  v_inst_paid       NUMERIC(12,2);
  v_inst_remaining  NUMERIC(12,2);
  v_total_allocated NUMERIC(12,2) := 0;
  v_installment_ids UUID[];
  v_installment     fee_installments%ROWTYPE;
  v_payment         payments%ROWTYPE;
  v_result          JSONB;
BEGIN
  -- === 1. Validate input ===
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;

  IF p_payment_method IS NULL OR p_payment_method NOT IN
     ('cash', 'upi', 'bank_transfer', 'card', 'other') THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_METHOD';
  END IF;

  -- === 2. Lock admission row (serializes concurrent payments) ===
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

  -- === 3. Admission-level overpayment check ===
  v_new_paid := v_amount_paid + p_amount;
  IF v_new_paid > v_total_fee THEN
    RAISE EXCEPTION 'OVERPAYMENT';
  END IF;

  -- === 4. Validate and lock installments (ascending ID order) ===
  IF jsonb_array_length(p_allocations) > 0 THEN
    SELECT ARRAY_AGG(a->>'installment_id'::UUID ORDER BY a->>'installment_id')
      INTO v_installment_ids
     FROM jsonb_array_elements(p_allocations) AS a;

    FOR v_installment IN
      SELECT * FROM fee_installments
       WHERE account_id = p_account_id
         AND id = ANY(v_installment_ids)
       ORDER BY id
       FOR UPDATE
    LOOP
      IF v_installment.admission_id != p_admission_id THEN
        RAISE EXCEPTION 'INSTALLMENT_FOREIGN';
      END IF;
    END LOOP;

    IF array_length(v_installment_ids, 1) IS DISTINCT FROM (
      SELECT count(*) FROM fee_installments
       WHERE id = ANY(v_installment_ids)
         AND account_id = p_account_id
    ) THEN
      RAISE EXCEPTION 'INSTALLMENT_NOT_FOUND';
    END IF;

    -- === 5. Validate each allocation ===
    FOR v_allocation IN SELECT * FROM jsonb_array_elements(p_allocations)
    LOOP
      v_installment_id := (v_allocation->>'installment_id')::UUID;
      v_alloc_amount := (v_allocation->>'amount')::NUMERIC;

      -- Positive allocation amount
      IF v_alloc_amount IS NULL OR v_alloc_amount <= 0 THEN
        RAISE EXCEPTION 'INVALID_ALLOCATION';
      END IF;

      -- Get current installment state (already locked)
      SELECT amount, amount_paid
        INTO v_inst_amount, v_inst_paid
        FROM fee_installments
       WHERE id = v_installment_id;

      v_inst_remaining := v_inst_amount - v_inst_paid;

      -- Allocation cannot exceed installment remaining balance
      IF v_alloc_amount > v_inst_remaining THEN
        RAISE EXCEPTION 'ALLOCATION_EXCEEDS_INSTALLMENT';
      END IF;

      v_total_allocated := v_total_allocated + v_alloc_amount;
    END LOOP;

    -- Total allocations must equal payment amount
    IF v_total_allocated != p_amount THEN
      RAISE EXCEPTION 'ALLOCATION_EXCEEDS_PAYMENT';
    END IF;
  END IF;

  -- === 6. Insert payment row ===
  INSERT INTO payments (
    account_id, admission_id, amount, payment_date,
    payment_method, reference_number, notes, created_by
  )
  VALUES (
    p_account_id, p_admission_id, p_amount, p_payment_date,
    p_payment_method, p_reference_number, p_notes, auth.uid()
  )
  RETURNING * INTO v_payment;

  v_payment_id := v_payment.id;

  -- === 7. Insert allocation rows and update installments ===
  IF jsonb_array_length(p_allocations) > 0 THEN
    FOR v_allocation IN SELECT * FROM jsonb_array_elements(p_allocations)
    LOOP
      v_installment_id := (v_allocation->>'installment_id')::UUID;
      v_alloc_amount := (v_allocation->>'amount')::NUMERIC;

      INSERT INTO payment_allocations (
        account_id, payment_id, installment_id, amount
      )
      VALUES (
        p_account_id, v_payment_id, v_installment_id, v_alloc_amount
      );

      -- Update installment maintained state
      UPDATE fee_installments
         SET amount_paid = amount_paid + v_alloc_amount,
             status = CASE
                       WHEN amount_paid + v_alloc_amount >= amount THEN 'paid'
                       ELSE 'partial'
                     END,
             updated_at = NOW()
       WHERE id = v_installment_id;
    END LOOP;
  END IF;

  -- === 8. Update admission aggregate fields ===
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

  -- === 9. Build result JSON ===
  SELECT jsonb_build_object(
    'payment', to_jsonb(v_payment),
    'allocations', COALESCE(
      (SELECT jsonb_agg(
        jsonb_build_object(
          'id', pa.id,
          'payment_id', pa.payment_id,
          'installment_id', pa.installment_id,
          'amount', pa.amount
        )
      )
      FROM payment_allocations pa
      WHERE pa.payment_id = v_payment_id),
      '[]'::jsonb
    ),
    'installments', COALESCE(
      (SELECT jsonb_agg(
        jsonb_build_object(
          'id', fi.id,
          'installment_number', fi.installment_number,
          'amount', fi.amount,
          'amount_paid', fi.amount_paid,
          'status', fi.status,
          'due_date', fi.due_date
        ) ORDER BY fi.installment_number
      )
      FROM fee_installments fi
      WHERE fi.id = ANY(v_installment_ids)),
      '[]'::jsonb
    )
  ) INTO v_result;

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.record_installment_payment(UUID, UUID, NUMERIC, TEXT, DATE, TEXT, TEXT, JSONB) IS
  'Phase 2A: atomically record a payment and distribute it across installments. Locks admission then installments (ascending ID order) to prevent deadlocks. Raises INVALID_AMOUNT, INVALID_PAYMENT_METHOD, INVALID_ALLOCATION, ADMISSION_NOT_FOUND, ADMISSION_CANCELLED, INSTALLMENT_NOT_FOUND, INSTALLMENT_FOREIGN, ALLOCATION_EXCEEDS_PAYMENT, ALLOCATION_EXCEEDS_INSTALLMENT, OVERPAYMENT.';

-- ============================================================
-- End of migration
-- ============================================================