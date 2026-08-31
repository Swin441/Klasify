// ============================================================
// Attendance UI helpers — pure, unit-testable, no I/O.
//
// Client-side helpers for the Phase 5 attendance operations UI
// (src/app/(dashboard)/attendance + src/components/attendance).
// Same convention as src/lib/admissions/ui.ts: functions are total,
// never throw on bad input, and only shape data the attendance API
// already scoped to the authenticated account. All security stays
// server-side behind the existing account-scoped routes.
// ============================================================

import type { AttendanceStatus } from './validation'

// Type-only import: service owns the wire contract; ui.ts only shapes
// what the service already returns (no cycle — service never imports ui).
import type { AttendanceHistoryRow } from './service'

/** One editable roster row on the attendance screen. */
export interface RosterEntry {
  /** The admission row id — also attendance_records.admission_id. */
  admissionId: string;
  /** Contact name when resolvable, else a stable fallback label. */
  displayName: string;
  /** Secondary line (phone, or an id fragment as last resort). */
  subtitle: string;
  status: AttendanceStatus;
  /** Phase 15: true when the student has no record (is Pending). */
  pending: boolean;
}

export interface AttendanceSummary {
  total: number;
  present: number;
  absent: number;
  late: number;
}

/** Record shape accepted by POST /api/attendance/batches/[batchId]/session. */
export interface AttendanceSaveRecord {
  admission_id: string;
  status: AttendanceStatus;
}

const STATUSES: readonly AttendanceStatus[] = ['present', 'absent', 'late'];

/**
 * Coerce an untrusted status value into a valid AttendanceStatus.
 * Anything missing/unrecognised falls back to 'present', matching
 * getRosterWithAttendance's backend default of mapping admissions
 * without a saved record to 'present'.
 */
export function normalizeStatus(value: unknown): AttendanceStatus {
  return STATUSES.includes(value as AttendanceStatus)
    ? (value as AttendanceStatus)
    : 'present';
}

/** A new array where every entry is marked present (input untouched). */
export function markAllPresent(entries: readonly RosterEntry[]): RosterEntry[] {
  return entries.map((entry) => ({ ...entry, status: 'present' as const }));
}

/** Toolbar chip counts. Unrecognised statuses count as present. */
export function summarizeRoster(
  entries: readonly RosterEntry[],
): AttendanceSummary {
  const summary: AttendanceSummary = {
    total: entries.length,
    present: 0,
    absent: 0,
    late: 0,
  };
  for (const entry of entries) {
    summary[normalizeStatus(entry.status)] += 1;
  }
  return summary;
}

/** Build the records array for the POST /session request body. */
export function buildSavePayload(
  entries: readonly RosterEntry[],
): AttendanceSaveRecord[] {
  return entries.map((entry) => ({
    admission_id: entry.admissionId,
    status: normalizeStatus(entry.status),
  }));
}

// ------------------------------------------------------------
// Student history (drawer)
// ------------------------------------------------------------

export interface AttendanceHistorySummary {
  total: number;
  present: number;
  absent: number;
  late: number;
}

/** Headline counts for the history drawer's summary card. */
export function summarizeHistory(
  rows: readonly AttendanceHistoryRow[],
): AttendanceHistorySummary {
  const summary: AttendanceHistorySummary = {
    total: rows.length,
    present: 0,
    absent: 0,
    late: 0,
  };
  for (const row of rows) {
    summary[normalizeStatus(row.status)] += 1;
  }
  return summary;
}

/**
 * ((present + late) / total sessions) × 100, rounded to the nearest
 * whole percent. Late counts as attended. Returns null when there are
 * no sessions so callers can show an explicit empty representation
 * instead of a fake 0% or NaN.
 */
export function attendancePercentage(
  summary: AttendanceHistorySummary,
): number | null {
  if (summary.total === 0) return null;
  const attended = summary.present + summary.late;
  return Math.round((attended / summary.total) * 100);
}

/**
 * Newest sessions first ('YYYY-MM-DD' compares correctly as a plain
 * string). Returns a new array; ties keep their original order
 * (Array#sort is stable), and the input is never mutated.
 */
export function sortHistoryDesc(
  rows: readonly AttendanceHistoryRow[],
): AttendanceHistoryRow[] {
  return [...rows].sort((a, b) =>
    a.session_date < b.session_date ? 1 : a.session_date > b.session_date ? -1 : 0,
  );
}
