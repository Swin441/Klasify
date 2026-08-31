// ============================================================
// Attendance automation timing + configuration - Phase 15.
//
// The ONLY place timing constants for the automated attendance loop
// live, so the request delay / response window are not scattered as
// magic numbers through the codebase. Institute-level per-account
// configuration is deliberately out of MVP scope; deployment can
// override the defaults via env vars.
//
// Default behaviour (product definition):
//   - a request goes out 10 minutes after the class's scheduled end,
//   - students have 6 hours from then to respond,
//   - non-responders remain PENDING (no record row) - they are NEVER
//     auto-converted to absent.
// ============================================================

export const ATTENDANCE_REQUEST_DELAY_MINUTES = 10
export const ATTENDANCE_RESPONSE_WINDOW_HOURS = 6

/** Configured request delay (env override allowed, clamped >= 0). */
export function attendanceRequestDelayMinutes(): number {
  const raw = process.env.ATTENDANCE_REQUEST_DELAY_MINUTES
  const n = raw ? Number(raw) : NaN
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : ATTENDANCE_REQUEST_DELAY_MINUTES
}

/** Configured response window in hours (env override allowed, min 1). */
export function attendanceResponseWindowHours(): number {
  const raw = process.env.ATTENDANCE_RESPONSE_WINDOW_HOURS
  const n = raw ? Number(raw) : NaN
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : ATTENDANCE_RESPONSE_WINDOW_HOURS
}

/**
 * The class's scheduled end as a local Date (class_date + end_time).
 * Used as the anchor for the request delay and response window.
 */
export function classEndDate(
  classDate: string,
  endTime: string,
): Date {
  return new Date(`${classDate}T${endTime}`)
}

/** Attendance request due time = class end + request delay. */
export function requestDueDate(
  classDate: string,
  endTime: string,
): Date {
  return new Date(classEndDate(classDate, endTime).getTime() + attendanceRequestDelayMinutes() * 60_000)
}

/** Response window close = class end + delay + response window. */
export function responseWindowCloseDate(
  classDate: string,
  endTime: string,
): Date {
  return new Date(
    requestDueDate(classDate, endTime).getTime() +
      attendanceResponseWindowHours() * 3_600_000,
  )
}
