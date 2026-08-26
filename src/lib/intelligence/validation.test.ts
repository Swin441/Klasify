// ============================================================
// Unit tests for src/lib/intelligence/validation.ts.
//
// Covers the ONLY client-supplied input of Phase 11: the range
// parameter. Defaults on absence, accepts presets exactly, rejects
// everything else rather than silently widening.
// ============================================================

import { describe, expect, it } from 'vitest'

import {
  DEFAULT_RANGE,
  RANGE_DAYS,
  RANGE_KEYS_LIST,
  parseRangeParam,
  rangeLabel,
} from './validation'

describe('parseRangeParam', () => {
  it('returns the product default when the parameter is absent', () => {
    expect(parseRangeParam(null)).toEqual({ range: DEFAULT_RANGE, error: null })
    expect(parseRangeParam(undefined)).toEqual({
      range: DEFAULT_RANGE,
      error: null,
    })
    expect(parseRangeParam('')).toEqual({ range: DEFAULT_RANGE, error: null })
    expect(DEFAULT_RANGE).toBe('30d')
  })

  it('accepts every supported preset exactly', () => {
    for (const key of RANGE_KEYS_LIST) {
      expect(parseRangeParam(key)).toEqual({ range: key, error: null })
    }
  })

  it('accepts padded values (query strings can carry spaces)', () => {
    expect(parseRangeParam(' 7d ')).toEqual({ range: '7d', error: null })
  })

  it('rejects unknown ranges instead of defaulting silently', () => {
    const result = parseRangeParam('14d')
    expect(result.range).toBeNull()
    expect(result.error).toBe('range must be one of: 7d, 30d, 90d')
  })

  it('rejects malformed injection attempts', () => {
    for (const bad of ['7', '30days', '../../etc', '30D', 'null']) {
      expect(parseRangeParam(bad).error).not.toBeNull()
    }
  })
})

describe('RANGE_DAYS / rangeLabel', () => {
  it('maps presets to canonical day lengths', () => {
    expect(RANGE_DAYS).toEqual({ '7d': 7, '30d': 30, '90d': 90 })
  })

  it('labels ranges in plain operator language', () => {
    expect(rangeLabel('7d')).toBe('Last 7 days')
    expect(rangeLabel('90d')).toBe('Last 90 days')
  })
})
