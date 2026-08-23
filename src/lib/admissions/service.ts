// ============================================================
// Admissions service — server-side admission lifecycle on top of
// the migration 042 schema (admissions + student_profiles).
//
// Mirrors the architecture of src/lib/follow-ups/service.ts and
// src/lib/deals/service.ts:
//
//   - every operation takes an accountId derived from the
//     authenticated server context (never client-supplied),
//   - every referenced entity (deal, contact, course, batch,
//     counsellor) is validated to belong to the current account
//     before any write,
//   - duplicate admissions for one deal are impossible: the
//     UNIQUE(account_id, deal_id) constraint from migration 042
//     is the race-safe final boundary, and this layer checks
//     first to return a friendly error,
//   - converting a deal also seeds its student_profiles row; if
//     that insert fails the admission is removed again so the
//     caller never sees a half-converted deal,
//   - typed errors map cleanly onto HTTP statuses.
//
// The composite account-safe foreign keys from migration 042
// remain the final security/integrity boundary.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import {
  derivePaymentStatus,
  isAdmissionStatus,
  isPaymentStatus,
  validateAdmissionCreate,
  validateAdmissionUpdate,
  validatePaymentInput,
  validateStudentProfileInput,
  type AdmissionCreateInput,
  type AdmissionStatusValue,
  type AdmissionUpdateInput,
  type PaymentInput,
  type PaymentStatusValue,
  type StudentProfileInput,
} from './validation'

// Re-export the input types so API routes can import them from the
// service layer (same convention as follow-ups/deals services).
export type {
  AdmissionCreateInput,
  AdmissionUpdateInput,
  PaymentInput,
  StudentProfileInput,
} from './validation'

// ------------------------------------------------------------
// Errors — same convention as follow-ups/coaching/deals services.
// ------------------------------------------------------------

export class AdmissionValidationError extends Error {
  readonly status = 400
}

export class AdmissionNotFoundError extends Error {
  readonly status = 404
}

function throwIfError(
  error: { message?: string } | null,
  fallback: string,
): void {
  if (error) throw new Error(error.message ?? fallback)
}

// ------------------------------------------------------------
// Row shapes
// ------------------------------------------------------------

export interface AdmissionRow {
  id: string;
  account_id: string;
  deal_id: string;
  contact_id: string;
  course_id: string;
  batch_id: string | null;
  admission_date: string;
  total_fee: number;
  amount_paid: number;
  payment_status: PaymentStatusValue;
  payment_date: string | null;
  payment_reference: string | null;
  status: AdmissionStatusValue;
  counsellor_id: string | null;
  notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface AdmissionDealSummary {
  id: string;
  title: string | null;
  /** Qualification location captured on the source deal (migration 042). */
  location?: string | null;
  exam?: { id: string; name: string } | null;
}

export interface AdmissionDetailRow extends AdmissionRow {
  contact?: {
    id: string;
    name: string | null;
    phone: string;
    /** Nullable column on contacts (migration 001); embedded for the
     *  unified student views when present. */
    email?: string | null;
  } | null;
  course?: { id: string; name: string; fee: number; mode: string } | null;
  batch?: {
    id: string;
    name: string;
    class_timing: string | null;
    start_date: string | null;
    end_date: string | null;
  } | null;
  counsellor_name?: string | null;
  created_by_name?: string | null;
  student_profile?: StudentProfileRow | null;
  /** Source deal resolved by getAdmission (absent from list rows). */
  deal?: AdmissionDealSummary | null;
}

export interface StudentProfileRow {
  id: string;
  account_id: string;
  admission_id: string;
  contact_id: string;
  guardian_name: string | null;
  guardian_phone: string | null;
  education: string | null;
  graduation_year: number | null;
  created_at: string;
  updated_at: string;
}

const ADMISSION_SELECT = `
  id, account_id, deal_id, contact_id, course_id, batch_id,
  admission_date, total_fee, amount_paid, payment_status,
  payment_date, payment_reference, status, counsellor_id, notes,
  created_by, created_at, updated_at,
  contact:contacts(id, name, phone, email),
  course:courses(id, name, fee, mode),
  batch:batches(id, name, class_timing, start_date, end_date)
`

const CURRENT_ROW_SELECT = `
  id, account_id, deal_id, contact_id, course_id, batch_id,
  admission_date, total_fee, amount_paid, payment_status,
  payment_date, payment_reference, status, counsellor_id, notes,
  created_by
`

// ------------------------------------------------------------
// Shared helpers
// ------------------------------------------------------------

async function getAdmissionRowOrThrow(
  db: SupabaseClient,
  accountId: string,
  id: string,
): Promise<AdmissionRow> {
  const { data, error } = await db
    .from('admissions')
    .select(CURRENT_ROW_SELECT)
    .eq('account_id', accountId)
    .eq('id', id)
    .maybeSingle()
  throwIfError(error, 'Failed to load admission')
  if (!data) throw new AdmissionNotFoundError('Admission not found')
  return data as AdmissionRow
}

/**
 * Resolves display names for counsellor/creator user ids in one
 * extra query per distinct set (profiles cannot be embedded from
 * admissions because counsellor_id references auth.users).
 */
async function hydrateMemberNames(
  db: SupabaseClient,
  rows: Array<{ counsellor_id: string | null; created_by: string }>,
): Promise<Map<string, string>> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.counsellor_id) ids.add(row.counsellor_id);
    if (row.created_by) ids.add(row.created_by);
  }
  const names = new Map<string, string>();
  if (ids.size === 0) return names;
  const { data, error } = await db
    .from('profiles')
    .select('user_id, full_name, email')
    .in('user_id', [...ids]);
  throwIfError(error, 'Failed to load member names');
  for (const profile of data ?? []) {
    names.set(profile.user_id, profile.full_name || profile.email || 'Counsellor');
  }
  return names;
}

async function attachStudentProfile(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
): Promise<StudentProfileRow | null> {
  const { data, error } = await db
    .from('student_profiles')
    .select('*')
    .eq('account_id', accountId)
    .eq('admission_id', admissionId)
    .maybeSingle();
  throwIfError(error, 'Failed to load student profile');
  return (data as StudentProfileRow | null) ?? null;
}

async function assertCourseInAccount(
  db: SupabaseClient,
  accountId: string,
  courseId: string,
): Promise<void> {
  const { data, error } = await db
    .from('courses')
    .select('id')
    .eq('id', courseId)
    .eq('account_id', accountId)
    .maybeSingle()
  throwIfError(error, 'Failed to validate course')
  if (!data) {
    throw new AdmissionValidationError('Course does not belong to this account')
  }
}

async function assertBatchForCourse(
  db: SupabaseClient,
  accountId: string,
  batchId: string,
  courseId: string,
): Promise<void> {
  const { data, error } = await db
    .from('batches')
    .select('id, course_id')
    .eq('id', batchId)
    .eq('account_id', accountId)
    .maybeSingle()
  throwIfError(error, 'Failed to validate batch')
  if (!data) {
    throw new AdmissionValidationError('Batch does not belong to this account')
  }
  if (data.course_id !== courseId) {
    throw new AdmissionValidationError(
      'Batch does not belong to the selected course',
    )
  }
}

async function assertCounsellorInAccount(
  db: SupabaseClient,
  accountId: string,
  counsellorId: string,
): Promise<void> {
  const { data, error } = await db
    .from('profiles')
    .select('user_id')
    .eq('user_id', counsellorId)
    .eq('account_id', accountId)
    .maybeSingle()
  throwIfError(error, 'Failed to validate counsellor')
  if (!data) {
    throw new AdmissionValidationError(
      'Counsellor does not belong to this account',
    )
  }
}

// ------------------------------------------------------------
// Create — deal → admission conversion
// ------------------------------------------------------------

export async function createAdmissionFromDeal(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  input: AdmissionCreateInput,
): Promise<AdmissionDetailRow> {
  const validationError = validateAdmissionCreate(input);
  if (validationError) throw new AdmissionValidationError(validationError);

  // Deal must exist inside the caller's account.
  const { data: deal, error: dealError } = await db
    .from('deals')
    .select('id, contact_id, exam_id, course_id, batch_id, title')
    .eq('id', String(input.deal_id))
    .eq('account_id', accountId)
    .maybeSingle()
  throwIfError(dealError, 'Failed to load deal');
  if (!deal) {
    throw new AdmissionValidationError('Deal does not belong to this account')
  }

  // Duplicate guard — friendly check first; the DB unique constraint
  // on (account_id, deal_id) remains the race-safe boundary.
  const { data: existing, error: existingError } = await db
    .from('admissions')
    .select('id')
    .eq('account_id', accountId)
    .eq('deal_id', String(input.deal_id))
    .maybeSingle()
  throwIfError(existingError, 'Failed to check for an existing admission');
  if (existing) {
    throw new AdmissionValidationError(
      'An admission already exists for this deal',
    )
  }

  // Contact comes from the deal (admissions.contact_id is NOT NULL).
  if (!deal.contact_id) {
    throw new AdmissionValidationError(
      'The deal has no linked contact — link a contact before converting',
    )
  }

  // Course: explicit input wins over the deal's qualification.
  const courseId = (
    input.course_id ? String(input.course_id) : deal.course_id
  ) as string | null;
  if (!courseId) {
    throw new AdmissionValidationError(
      'A course is required — qualify the deal with a course or pass course_id',
    )
  }
  await assertCourseInAccount(db, accountId, courseId);

  // Batch: explicit input wins over the deal's qualification.
  const batchId: string | null = input.batch_id
    ? String(input.batch_id)
    : (deal.batch_id ?? null);
  if (batchId) await assertBatchForCourse(db, accountId, batchId, courseId);

  // Counsellor defaults to the converting user.
  const counsellorId = input.counsellor_id
    ? String(input.counsellor_id)
    : userId;
  await assertCounsellorInAccount(db, accountId, counsellorId);

  const totalFee = Number(input.total_fee);
  const amountPaid =
    input.amount_paid == null || input.amount_paid === ''
      ? 0
      : Number(input.amount_paid);
  const paymentStatus = derivePaymentStatus(totalFee, amountPaid);

  // Insert the admission. A concurrent conversion loses here with a
  // unique violation — surface it as the same friendly duplicate error.
  const { data: admission, error: insertError } = await db
    .from('admissions')
    .insert({
      account_id: accountId,
      deal_id: String(input.deal_id),
      contact_id: deal.contact_id,
      course_id: courseId,
      batch_id: batchId,
      admission_date: String(input.admission_date),
      total_fee: totalFee,
      amount_paid: amountPaid,
      payment_status: paymentStatus,
      payment_date: input.payment_date ? String(input.payment_date) : null,
      payment_reference: input.payment_reference
        ? String(input.payment_reference).trim()
        : null,
      status: 'admitted',
      counsellor_id: counsellorId,
      notes: input.notes ? String(input.notes).trim() : null,
      created_by: userId,
    })
    .select(ADMISSION_SELECT)
    .single();

  if (insertError) {
    if (insertError.code === '23505') {
      throw new AdmissionValidationError(
        'An admission already exists for this deal',
      )
    }
    throwIfError(insertError, 'Failed to create admission');
  }

  // Seed the student profile row. If this fails, roll the admission
  // back so a deal is never left half-converted.
  const { error: profileError } = await db.from('student_profiles').insert({
    account_id: accountId,
    admission_id: admission!.id,
    contact_id: deal.contact_id,
  });
  if (profileError) {
    await db
      .from('admissions')
      .delete()
      .eq('account_id', accountId)
      .eq('id', admission!.id);
    throwIfError(profileError, 'Failed to create the student profile');
  }

  const names = await hydrateMemberNames(db, [
    { counsellor_id: counsellorId, created_by: userId },
  ]);
  const profile = await attachStudentProfile(db, accountId, admission!.id);
  return {
    ...(admission as unknown as AdmissionDetailRow),
    counsellor_name: names.get(counsellorId) ?? null,
    created_by_name: names.get(userId) ?? null,
    student_profile: profile,
  };
}

// ------------------------------------------------------------
// Read
// ------------------------------------------------------------

export interface AdmissionFilters {
  status?: string;
  payment_status?: string;
  course_id?: string;
  batch_id?: string;
  counsellor_id?: string;
  /** Inclusive ISO date lower bound on admission_date. */
  from?: string;
  /** Inclusive ISO date upper bound on admission_date. */
  to?: string;
}

export async function listAdmissions(
  db: SupabaseClient,
  accountId: string,
  filters: AdmissionFilters = {},
): Promise<AdmissionDetailRow[]> {
  if (filters.status && !isAdmissionStatus(filters.status)) {
    throw new AdmissionValidationError('status must be admitted or cancelled')
  }
  if (filters.payment_status && !isPaymentStatus(filters.payment_status)) {
    throw new AdmissionValidationError(
      'payment_status must be pending, partial, or paid',
    )
  }

  let query = db
    .from('admissions')
    .select(ADMISSION_SELECT)
    .eq('account_id', accountId)
    .order('created_at', { ascending: false });

  if (filters.status) query = query.eq('status', filters.status);
  if (filters.payment_status) {
    query = query.eq('payment_status', filters.payment_status);
  }
  if (filters.course_id) query = query.eq('course_id', filters.course_id);
  if (filters.batch_id) query = query.eq('batch_id', filters.batch_id);
  if (filters.counsellor_id) {
    query = query.eq('counsellor_id', filters.counsellor_id);
  }
  if (filters.from) query = query.gte('admission_date', filters.from);
  if (filters.to) query = query.lte('admission_date', filters.to);

  const { data, error } = await query;
  throwIfError(error, 'Failed to list admissions');

  const rows = (data ?? []) as unknown as AdmissionDetailRow[];
  const names = await hydrateMemberNames(db, rows);
  for (const row of rows) {
    row.counsellor_name = row.counsellor_id
      ? (names.get(row.counsellor_id) ?? null)
      : null;
    row.created_by_name = names.get(row.created_by) ?? null;
  }
  return rows;
}

export async function getAdmission(
  db: SupabaseClient,
  accountId: string,
  id: string,
): Promise<AdmissionDetailRow> {
  const { data, error } = await db
    .from('admissions')
    .select(ADMISSION_SELECT)
    .eq('account_id', accountId)
    .eq('id', id)
    .maybeSingle()
  throwIfError(error, 'Failed to load admission');
  if (!data) throw new AdmissionNotFoundError('Admission not found');

  const row = data as unknown as AdmissionDetailRow;
  const names = await hydrateMemberNames(db, [row]);
  row.counsellor_name = row.counsellor_id
    ? (names.get(row.counsellor_id) ?? null)
    : null;
  row.created_by_name = names.get(row.created_by) ?? null;
  row.student_profile = await attachStudentProfile(db, accountId, id);

  // Resolve the exam through the source deal's qualification so the
  // detail page can show the exam by name. Location rides along for
  // the unified student views.
  const { data: deal, error: dealError } = await db
    .from('deals')
    .select('id, title, location, exam:exams(id, name)')
    .eq('account_id', accountId)
    .eq('id', row.deal_id)
    .maybeSingle();
  throwIfError(dealError, 'Failed to load the source deal');
  if (deal) {
    // supabase-js generics model the to-one exam embed as an array
    // without generated Database types; at runtime PostgREST returns
    // the single related exam object.
    row.deal = deal as unknown as AdmissionDealSummary;
  }
  return row;
}

// ------------------------------------------------------------
// Update / cancel
// ------------------------------------------------------------

export async function updateAdmission(
  db: SupabaseClient,
  accountId: string,
  id: string,
  input: AdmissionUpdateInput,
): Promise<AdmissionDetailRow> {
  const current = await getAdmissionRowOrThrow(db, accountId, id);

  const validationError = validateAdmissionUpdate(input, {
    course_id: current.course_id,
    batch_id: current.batch_id,
    admission_date: current.admission_date,
    total_fee: Number(current.total_fee),
    amount_paid: Number(current.amount_paid),
    payment_status: current.payment_status,
    payment_date: current.payment_date,
    payment_reference: current.payment_reference,
    counsellor_id: current.counsellor_id,
    notes: current.notes,
    status: current.status,
  });
  if (validationError) throw new AdmissionValidationError(validationError);

  // Cross-account relationship checks for changed references.
  const nextCourseId =
    input.course_id === undefined ? current.course_id : String(input.course_id);
  const nextBatchId =
    input.batch_id === undefined ? current.batch_id : String(input.batch_id);
  if (nextCourseId) {
    await assertCourseInAccount(db, accountId, nextCourseId);
  }
  if (nextBatchId) {
    if (!nextCourseId) {
      throw new AdmissionValidationError('A batch requires a course')
    }
    await assertBatchForCourse(db, accountId, nextBatchId, nextCourseId);
  }
  if (input.counsellor_id != null && input.counsellor_id !== '') {
    await assertCounsellorInAccount(db, accountId, String(input.counsellor_id));
  }

  const mergedTotalFee =
    input.total_fee === undefined
      ? Number(current.total_fee)
      : Number(input.total_fee);
  const mergedAmountPaid =
    input.amount_paid === undefined
      ? Number(current.amount_paid)
      : Number(input.amount_paid);
  const mergedPaymentStatus = derivePaymentStatus(
    mergedTotalFee,
    mergedAmountPaid,
  );

  const { data, error } = await db
    .from('admissions')
    .update({
      ...(input.course_id !== undefined ? { course_id: nextCourseId } : {}),
      ...(input.batch_id !== undefined ? { batch_id: nextBatchId } : {}),
      ...(input.admission_date !== undefined
        ? { admission_date: String(input.admission_date) }
        : {}),
      ...(input.total_fee !== undefined ? { total_fee: mergedTotalFee } : {}),
      ...(input.amount_paid !== undefined
        ? { amount_paid: mergedAmountPaid }
        : {}),
      // Status always re-derived from the merged amounts so the
      // payment badge can never drift out of sync.
      payment_status: mergedPaymentStatus,
      ...(input.payment_date !== undefined
        ? {
            payment_date:
              input.payment_date == null || input.payment_date === ''
                ? null
                : String(input.payment_date),
          }
        : {}),
      ...(input.payment_reference !== undefined
        ? {
            payment_reference:
              input.payment_reference == null || input.payment_reference === ''
                ? null
                : String(input.payment_reference).trim(),
          }
        : {}),
      ...(input.counsellor_id !== undefined
        ? {
            counsellor_id:
              input.counsellor_id == null || input.counsellor_id === ''
                ? null
                : String(input.counsellor_id),
          }
        : {}),
      ...(input.notes !== undefined
        ? {
            notes:
              input.notes == null || input.notes === ''
                ? null
                : String(input.notes).trim(),
          }
        : {}),
    })
    .eq('account_id', accountId)
    .eq('id', id)
    .select(ADMISSION_SELECT)
    .single();
  throwIfError(error, 'Failed to update admission');

  const row = data as unknown as AdmissionDetailRow;
  const names = await hydrateMemberNames(db, [row]);
  row.counsellor_name = row.counsellor_id
    ? (names.get(row.counsellor_id) ?? null)
    : null;
  row.created_by_name = names.get(row.created_by) ?? null;
  row.student_profile = await attachStudentProfile(db, accountId, id);
  return row;
}

/**
 * Safe status transition: admitted → cancelled only. Cancelled
 * admissions are immutable afterwards (enforced by the validators).
 */
export async function cancelAdmission(
  db: SupabaseClient,
  accountId: string,
  id: string,
): Promise<AdmissionDetailRow> {
  const current = await getAdmissionRowOrThrow(db, accountId, id);
  if (current.status === 'cancelled') {
    throw new AdmissionValidationError('This admission is already cancelled')
  }
  const { data, error } = await db
    .from('admissions')
    .update({ status: 'cancelled' })
    .eq('account_id', accountId)
    .eq('id', id)
    .select(ADMISSION_SELECT)
    .single();
  throwIfError(error, 'Failed to cancel admission');
  const row = data as unknown as AdmissionDetailRow;
  const names = await hydrateMemberNames(db, [row]);
  row.counsellor_name = row.counsellor_id
    ? (names.get(row.counsellor_id) ?? null)
    : null;
  row.created_by_name = names.get(row.created_by) ?? null;
  return row;
}

// ------------------------------------------------------------
// Payments
// ------------------------------------------------------------

export async function recordPayment(
  db: SupabaseClient,
  accountId: string,
  id: string,
  input: PaymentInput,
): Promise<AdmissionDetailRow> {
  const current = await getAdmissionRowOrThrow(db, accountId, id);

  const validationError = validatePaymentInput(input, {
    total_fee: Number(current.total_fee),
    amount_paid: Number(current.amount_paid),
    status: current.status,
  });
  if (validationError) throw new AdmissionValidationError(validationError);

  const nextAmountPaid =
    input.amount_paid === undefined
      ? Number(current.amount_paid)
      : Number(input.amount_paid);
  // Re-derive so the stored status always matches the amounts.
  const nextStatus = derivePaymentStatus(
    Number(current.total_fee),
    nextAmountPaid,
  );

  const { data, error } = await db
    .from('admissions')
    .update({
      amount_paid: nextAmountPaid,
      payment_status: nextStatus,
      ...(input.payment_date !== undefined
        ? {
            payment_date:
              input.payment_date == null || input.payment_date === ''
                ? null
                : String(input.payment_date),
          }
        : {}),
      ...(input.payment_reference !== undefined
        ? {
            payment_reference:
              input.payment_reference == null || input.payment_reference === ''
                ? null
                : String(input.payment_reference).trim(),
          }
        : {}),
    })
    .eq('account_id', accountId)
    .eq('id', id)
    .select(ADMISSION_SELECT)
    .single();
  throwIfError(error, 'Failed to record payment');

  const row = data as unknown as AdmissionDetailRow;
  const names = await hydrateMemberNames(db, [row]);
  row.counsellor_name = row.counsellor_id
    ? (names.get(row.counsellor_id) ?? null)
    : null;
  row.created_by_name = names.get(row.created_by) ?? null;
  return row;
}

// ------------------------------------------------------------
// Student profile
// ------------------------------------------------------------

export async function getStudentProfile(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
): Promise<StudentProfileRow | null> {
  // Ensure the admission exists in this account (404 otherwise).
  await getAdmissionRowOrThrow(db, accountId, admissionId);
  return attachStudentProfile(db, accountId, admissionId);
}

export async function updateStudentProfile(
  db: SupabaseClient,
  accountId: string,
  admissionId: string,
  input: StudentProfileInput,
): Promise<StudentProfileRow> {
  const validationError = validateStudentProfileInput(input);
  if (validationError) throw new AdmissionValidationError(validationError);

  const admission = await getAdmissionRowOrThrow(db, accountId, admissionId);

  const payload = {
    account_id: accountId,
    admission_id: admissionId,
    contact_id: admission.contact_id,
    guardian_name:
      input.guardian_name == null || input.guardian_name === ''
        ? null
        : String(input.guardian_name).trim(),
    guardian_phone:
      input.guardian_phone == null || input.guardian_phone === ''
        ? null
        : String(input.guardian_phone).trim(),
    education:
      input.education == null || input.education === ''
        ? null
        : String(input.education).trim(),
    graduation_year:
      input.graduation_year == null || input.graduation_year === ''
        ? null
        : Number(input.graduation_year),
  };

  // Upsert on the (account_id, admission_id) unique key so the first
  // edit creates the row and later edits update it.
  const { data, error } = await db
    .from('student_profiles')
    .upsert(payload, { onConflict: 'account_id,admission_id' })
    .select('*')
    .single();
  throwIfError(error, 'Failed to save the student profile');
  return data as StudentProfileRow;
}