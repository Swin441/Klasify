// ============================================================
// Institute Intelligence validation — pure, unit-testable, no I/O.
//
// Validates the only client-supplied input of Phase 11: the
// `range` query parameter of GET /api/intelligence/overview.
//
// Same convention as src/lib/smart-followups/validation.ts: every
// validator returns `null` (or a parsed value) when valid, otherwise
// a short human-readable error. Unknown values are REJECTED rather
// than silently widened to the default.
// ============================================================

/** Supported preset ranges, in display order. */
export const RANGE_KEYS = ['7d', '30d', '90d'] as const

export type RangeKey = (typeof RANGE_KEYS)[number]

/** Read-only list, for tests and the range switcher UI. */
export const RANGE_KEYS_LIST: readonly RangeKey[] = RANGE_KEYS

/** Product default when the parameter is absent/empty. */
export const DEFAULT_RANGE: RangeKey = '30d'

/** Canonical day lengths behind each preset key. */
export const RANGE_DAYS: Record<RangeKey, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
}

/** Human label for a range, shown in the header + period subtitle. */
export function rangeLabel(range: RangeKey): string {
  return `Last ${RANGE_DAYS[range]} days`
}

/**
 * Parse the `?range=` query parameter.
 *
 *   null | ''          -> the product default ({ range: DEFAULT_RANGE })
 *   '7d'|'30d'|'90d'   -> that range
 *   anything else      -> { error } (route maps this to HTTP 400)
 *
 * Custom date ranges were deliberately deferred: the preset switcher
 * matches the existing dashboard pattern (7/30/90 tabs) and keeps the
 * API surface trivially cacheable and testable.
 */
export function parseRangeParam(
  value: string | null | undefined,
): { range: RangeKey; error: null } | { range: null; error: string } {
  if (value === null || value === undefined || value === '') {
    return { range: DEFAULT_RANGE, error: null }
  }
  const candidate = value.trim() as RangeKey
  if ((RANGE_KEYS_LIST as readonly string[]).includes(candidate)) {
    return { range: candidate, error: null }
  }
  return {
    range: null,
    error: `range must be one of: ${RANGE_KEYS_LIST.join(', ')}`,
  }
}
