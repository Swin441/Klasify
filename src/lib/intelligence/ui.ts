// ============================================================
// Institute Intelligence — pure, unit-testable, no I/O.
//
// Same convention as src/lib/students/ui.ts and
// src/lib/attendance/ui.ts: every function is total (never throws on
// bad input), never mutates its arguments and only shapes data the
// account-scoped intelligence service has already scoped correctly.
// The service layer calls these helpers; the dashboard imports the
// sorting/formatting ones directly.
//
// Nothing here reads the database.
// ============================================================

import type {
  AttentionIssue,
  AttentionSeverity,
  AttendanceDailyPoint,
  CollectionsDailyPoint,
  IntelligenceActivityItem,
} from './types'

// ------------------------------------------------------------
// Safe percentage math
// ------------------------------------------------------------

/**
 * Institute attendance percentage over the period. Late counts as
 * attended — the exact semantics of summarizeAttendance() in
 * src/lib/students/ui.ts. Division-by-zero safe: no marks -> null,
 * never a fabricated 0%.
 */
export function attendancePercentage(
  present: number,
  late: number,
  absent: number,
): number | null {
  const total = present + late + absent
  if (total <= 0) return null
  return Math.round(((present + late) / total) * 100)
}

/**
 * Collection rate = collected / expected * 100, rounded whole.
 * An institute with no fees configured yields null (nothing to
 * measure), not a misleading 0% or 100%.
 */
export function collectionRate(
  expected: number,
  collected: number,
): number | null {
  if (!(expected > 0)) return null
  return Math.round((collected / expected) * 100)
}

export interface ExamResultAggregateRow {
  absent: boolean
  /** NULL while absent — enforced by the migration 045 CHECK. */
  total_obtained: number | null
  total_maximum: number
}

/**
 * Average exam performance over a set of results: the mean of each
 * present student's percentage, excluding absentees and zero-maximum
 * exams (a divide-by-zero result can't contribute). Returns null when
 * nothing is measurable. Rounded ONCE at the end so intermediate
 * rounding cannot drift the mean.
 */
export function averageExamPercentage(
  results: readonly ExamResultAggregateRow[],
): number | null {
  let sum = 0
  let counted = 0
  for (const row of results) {
    if (row.absent) continue
    if (!(row.total_maximum > 0)) continue
    const obtained =
      typeof row.total_obtained === 'number' ? row.total_obtained : 0
    sum += (obtained / row.total_maximum) * 100
    counted += 1
  }
  if (counted === 0) return null
  return Math.round(sum / counted)
}

/** Clamp money to a clean 2-decimal value after summing NUMERICs. */
export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100
}

// ------------------------------------------------------------
// Day buckets
// ------------------------------------------------------------

function utcDayKey(d: Date): string {
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * Inclusive UTC day keys spanning `days` ending on `end`. Used to
 * seed chart buckets so quiet days still render a 0 bar — the same
 * zero-fill philosophy as lastNDayKeys() in the legacy dashboard.
 */
export function buildUtcDayKeys(end: Date, days: number): string[] {
  const count = Math.max(1, Math.floor(days))
  const endStart = new Date(end)
  endStart.setUTCHours(0, 0, 0, 0)
  const keys: string[] = []
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(endStart.getTime() - i * 86_400_000)
    keys.push(utcDayKey(d))
  }
  return keys
}

/**
 * Zero-filled attendance buckets for every day key. Unknown dates in
 * the source map (defensive — the service only feeds in-range dates)
 * are ignored rather than invented.
 */
export function buildAttendanceSeries(
  dayKeys: readonly string[],
  marksByDate: ReadonlyMap<string, { present: number; late: number; absent: number }>,
): AttendanceDailyPoint[] {
  return dayKeys.map((date) => {
    const bucket = marksByDate.get(date)
    return {
      date,
      present: bucket?.present ?? 0,
      late: bucket?.late ?? 0,
      absent: bucket?.absent ?? 0,
    }
  })
}

/** Zero-filled collections buckets for every day key. */
export function buildCollectionsSeries(
  dayKeys: readonly string[],
  amountsByDate: ReadonlyMap<string, number>,
): CollectionsDailyPoint[] {
  return dayKeys.map((date) => ({
    date,
    amount: roundMoney(amountsByDate.get(date) ?? 0),
  }))
}

// ------------------------------------------------------------
// Attention ordering
// ------------------------------------------------------------

/** Lower sorts first. Mirrors the severity union order. */
const SEVERITY_RANK: Record<AttentionSeverity, number> = {
  high: 0,
  medium: 1,
  low: 2,
}

/**
 * Sort attention issues most-urgent-first WITHOUT mutating the input
 * array (Array.prototype.sort would — the copy keeps callers' arrays
 * pristine, which the tests pin). Ties keep the producer's insertion
 * order, so output is deterministic for identical inputs.
 */
export function sortAttentionIssues(
  issues: readonly AttentionIssue[],
): AttentionIssue[] {
  return [...issues].sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity],
  )
}

/**
 * Merge institute activity rows into one bounded feed. Ordering is
 * fully deterministic: newest `at` first; ties break by kind order
 * (admission < payment < exam < followup), then by id — so identical
 * inputs always render identically. The input arrays are untouched.
 */
const ACTIVITY_KIND_RANK: Record<IntelligenceActivityItem['kind'], number> = {
  admission: 0,
  payment: 1,
  exam: 2,
  followup: 3,
}

export function mergeActivityItems(
  groups: readonly IntelligenceActivityItem[][],
  limit: number,
): IntelligenceActivityItem[] {
  const merged = ([] as IntelligenceActivityItem[]).concat(...groups)
  merged.sort((a, b) => {
    if (a.at !== b.at) return a.at > b.at ? -1 : 1
    const kindDelta = ACTIVITY_KIND_RANK[a.kind] - ACTIVITY_KIND_RANK[b.kind]
    if (kindDelta !== 0) return kindDelta
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
  return merged.slice(0, Math.max(0, limit))
}

