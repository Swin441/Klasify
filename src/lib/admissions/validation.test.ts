import { describe, expect, it } from 'vitest'
import {
  derivePaymentStatus,
  isAdmissionStatus,
  isPaymentStatus,
  remainingBalance,
  validateAdmissionCreate,
  validateAdmissionTransition,
  validateAdmissionUpdate,
  validateAmountPaid,
  validatePaymentConsistency,
  validatePaymentInput,
  validateProfileGraduationYear,
  validateStudentProfileInput,
  validateTotalFee,
} from './validation'

const DEAL = '11111111-1111-4111-8111-111111111111'
const COURSE = '22222222-2222-4222-8222-222222222222'
const BATCH = '33333333-3333-4333-8333-333333333333'

const CURRENT = {
  course_id: COURSE,
  batch_id: BATCH,
  admission_date: '2026-09-01',
  total_fee: 10000,
  amount_paid: 0,
  payment_status: 'pending' as const,
  payment_date: null,
  payment_reference: null,
  counsellor_id: null,
  notes: null,
  status: 'admitted' as const,
}

describe('admissions validation', () => {
  // ----------------------------------------------------------
  // Valid admission
  // ----------------------------------------------------------

  it('accepts a valid admission payload', () => {
    expect(
      validateAdmissionCreate({
        deal_id: DEAL,
        course_id: COURSE,
        batch_id: BATCH,
        admission_date: '2026-09-01',
        total_fee: 10000,
        amount_paid: 5000,
        payment_status: 'partial',
        payment_date: '2026-09-01',
        payment_reference: 'REF-001',
        notes: 'Welcome',
      }),
    ).toBeNull()
  })

  // ----------------------------------------------------------
  // Duplicate admission blocked (service-level, DB unique)
  // ----------------------------------------------------------

  it('rejects a missing deal_id', () => {
    expect(
      validateAdmissionCreate({
        admission_date: '2026-09-01',
        total_fee: 10000,
      }),
    ).toMatch(/deal_id is required/)
  })

  // ----------------------------------------------------------
  // Invalid deal / course / batch (UUID shape)
  // ----------------------------------------------------------

  it('rejects malformed deal/course/batch ids', () => {
    expect(
      validateAdmissionCreate({
        deal_id: 'not-a-uuid',
        admission_date: '2026-09-01',
        total_fee: 10000,
      }),
    ).toMatch(/deal_id is required/)
    expect(
      validateAdmissionCreate({
        deal_id: DEAL,
        course_id: 'bad',
        admission_date: '2026-09-01',
        total_fee: 10000,
      }),
    ).toMatch(/course_id must be a valid UUID/)
    expect(
      validateAdmissionCreate({
        deal_id: DEAL,
        batch_id: 'bad',
        admission_date: '2026-09-01',
        total_fee: 10000,
      }),
    ).toMatch(/batch_id must be a valid UUID/)
  })

  // ----------------------------------------------------------
  // total_fee validation
  // ----------------------------------------------------------

  it('rejects a missing or negative total_fee', () => {
    expect(validateTotalFee(undefined)).toMatch(/total_fee is required/)
    expect(validateTotalFee(-1)).toMatch(/zero or greater/)
    expect(
      validateAdmissionCreate({ deal_id: DEAL, admission_date: '2026-09-01', total_fee: -5 }),
    ).toMatch(/total_fee/)
  })

  // ----------------------------------------------------------
  // amount_paid validation
  // ----------------------------------------------------------

  it('rejects a negative amount_paid', () => {
    expect(validateAmountPaid(-1)).toMatch(/zero or greater/)
  })

  it('accepts a zero or positive amount_paid', () => {
    expect(validateAmountPaid(0)).toBeNull()
    expect(validateAmountPaid(5000)).toBeNull()
  })

  // ----------------------------------------------------------
  // amount_paid cannot exceed total_fee
  // ----------------------------------------------------------

  it('rejects amount_paid exceeding total_fee', () => {
    expect(validatePaymentConsistency(10000, 15000, undefined)).toMatch(
      /amount_paid cannot exceed total_fee/,
    )
    expect(
      validateAdmissionCreate({
        deal_id: DEAL,
        admission_date: '2026-09-01',
        total_fee: 10000,
        amount_paid: 20000,
      }),
    ).toMatch(/amount_paid cannot exceed total_fee/)
  })

  // ----------------------------------------------------------
  // Payment status consistency
  // ----------------------------------------------------------

  it('derives payment status from amounts', () => {
    expect(derivePaymentStatus(10000, 0)).toBe('pending')
    expect(derivePaymentStatus(10000, 5000)).toBe('partial')
    expect(derivePaymentStatus(10000, 10000)).toBe('paid')
  })

  it('rejects an explicit status inconsistent with the amounts', () => {
    expect(validatePaymentConsistency(10000, 0, 'paid')).toMatch(/inconsistent/)
    expect(validatePaymentConsistency(10000, 10000, 'pending')).toMatch(/inconsistent/)
  })

  it('accepts a consistent explicit status', () => {
    expect(validatePaymentConsistency(10000, 5000, 'partial')).toBeNull()
  })

  // ----------------------------------------------------------
  // Remaining balance
  // ----------------------------------------------------------

  it('computes remaining balance and never goes negative', () => {
    expect(remainingBalance(10000, 4000)).toBe(6000)
    expect(remainingBalance(10000, 10000)).toBe(0)
    expect(remainingBalance(10000, 12000)).toBe(0)
  })

  // ----------------------------------------------------------
  // Status transitions
  // ----------------------------------------------------------

  it('allows admitted → cancelled only', () => {
    expect(validateAdmissionTransition('admitted', 'cancelled')).toBeNull()
    expect(validateAdmissionTransition('admitted', 'admitted')).toMatch(
      /Only cancelling/,
    )
    expect(validateAdmissionTransition('cancelled', 'cancelled')).toMatch(
      /cannot be changed/,
    )
    expect(validateAdmissionTransition('admitted', 'reopened')).toMatch(
      /admitted or cancelled/,
    )
  })

  // ----------------------------------------------------------
  // Update validation
  // ----------------------------------------------------------

  it('validates an update against the merged current row', () => {
    expect(validateAdmissionUpdate({ notes: 'Updated' }, CURRENT)).toBeNull()
    expect(
      validateAdmissionUpdate({ amount_paid: 20000 }, CURRENT),
    ).toMatch(/amount_paid cannot exceed total_fee/)
    expect(
      validateAdmissionUpdate({ status: 'cancelled' }, CURRENT),
    ).toBeNull()
    expect(
      validateAdmissionUpdate({ status: 'admitted' }, CURRENT),
    ).toMatch(/Only cancelling/)
  })

  // ----------------------------------------------------------
  // Payment input validation
  // ----------------------------------------------------------

  it('rejects an empty payment payload', () => {
    expect(validatePaymentInput({}, CURRENT)).toMatch(/Nothing to record/)
  })

  it('rejects payments on a cancelled admission', () => {
    expect(
      validatePaymentInput(
        { amount_paid: 1000 },
        { total_fee: 10000, amount_paid: 0, status: 'cancelled' },
      ),
    ).toMatch(/cancelled admission/)
  })

  it('rejects an over-payment via the payment endpoint', () => {
    expect(
      validatePaymentInput(
        { amount_paid: 20000 },
        { total_fee: 10000, amount_paid: 0, status: 'admitted' },
      ),
    ).toMatch(/amount_paid cannot exceed total_fee/)
  })

  // ----------------------------------------------------------
  // Student profile validation
  // ----------------------------------------------------------

  it('accepts a valid student profile', () => {
    expect(
      validateStudentProfileInput({
        guardian_name: 'Parent',
        guardian_phone: '+919999999999',
        education: 'Graduate',
        graduation_year: 2024,
      }),
    ).toBeNull()
  })

  it('rejects an out-of-range graduation year', () => {
    expect(validateProfileGraduationYear(1949)).toMatch(/between 1950 and 2100/)
    expect(validateProfileGraduationYear(2101)).toMatch(/between 1950 and 2100/)
  })

  it('rejects an over-long guardian name', () => {
    expect(
      validateStudentProfileInput({ guardian_name: 'x'.repeat(201) }),
    ).toMatch(/guardian_name must be 200 characters or fewer/)
  })

  // ----------------------------------------------------------
  // Enum guards
  // ----------------------------------------------------------

  it('recognises valid enums and rejects unknown ones', () => {
    expect(isPaymentStatus('paid')).toBe(true)
    expect(isPaymentStatus('refunded')).toBe(false)
    expect(isAdmissionStatus('admitted')).toBe(true)
    expect(isAdmissionStatus('pending')).toBe(false)
  })
})