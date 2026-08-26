// ============================================================
// Unit tests for src/lib/intelligence/ui.ts.
//
// Pure-function guarantees the dashboard relies on: safe divisions
// (never a fabricated 0%), zero-filled chart buckets, deterministic
// ordering, and NO mutation of caller-owned arrays.
// ============================================================

import { describe, expect, it } from 'vitest'

import type { AttentionIssue, IntelligenceActivityItem } from './types'
import {
  attendancePercentage,
  averageExamPercentage,
  buildAttendanceSeries,
  buildCollectionsSeries,
  buildUtcDayKeys,
  collectionRate,
  mergeActivityItems,
  roundMoney,
  sortAttentionIssues,
} from './ui'

describe('attendancePercentage', () => {
  it('counts late as attended (existing attendance semantics)', () => {
    // present 6 + late 2 = 8 attended of 10 marks -> 80%
    expect(attendancePercentage(6, 2, 2)).toBe(80)
  })

  it('rounds half up to whole numbers', () => {
    // 1/3 -> 33.33 -> 33 ; 2/3 -> 66.67 -> 67
    expect(attendancePercentage(1, 0, 2)).toBe(33)
    expect(attendancePercentage(2, 0, 1)).toBe(67)
  })

  it('is division-safe: no marks yields null, never 0%', () => {
    expect(attendancePercentage(0, 0, 0)).toBeNull()
  })

  it('treats all-absent as a real measurement (0%)', () => {
    expect(attendancePercentage(0, 0, 4)).toBe(0)
  })
})

describe('collectionRate', () => {
  it('computes whole-number percentages', () => {
    expect(collectionRate(10_000, 2_500)).toBe(25)
  })

  it('handles full collection', () => {
    expect(collectionRate(5_000, 5_000)).toBe(100)
  })

  it('is division-safe: no fees configured yields null', () => {
    expect(collectionRate(0, 0)).toBeNull()
  })

  it('clamps nothing — over-collection shows >100 honestly', () => {
    expect(collectionRate(100, 150)).toBe(150)
  })
})

describe('averageExamPercentage', () => {
  it('averages per-student percentages excluding absentees', () => {
    expect(
      averageExamPercentage([
        { absent: false, total_obtained: 50, total_maximum: 100 },
        { absent: true, total_obtained: null, total_maximum: 100 },
        { absent: false, total_obtained: 75, total_maximum: 100 },
      ]),
    ).toBe(63) // mean(50, 75) = 62.5 -> rounds once to 63
  })

  it('excludes zero-maximum results from the denominator', () => {
    expect(
      averageExamPercentage([
        { absent: false, total_obtained: 0, total_maximum: 0 },
        { absent: false, total_obtained: 60, total_maximum: 100 },
      ]),
    ).toBe(60)
  })

  it('returns null when nothing is measurable (no exams yet)', () => {
    expect(averageExamPercentage([])).toBeNull()
    expect(
      averageExamPercentage([{ absent: true, total_obtained: null, total_maximum: 100 }]),
    ).toBeNull()
  })
})

describe('buildUtcDayKeys', () => {
  it('builds an inclusive window ending today (UTC midnight)', () => {
    const end = new Date('2026-08-26T15:30:00.000Z')
    const keys = buildUtcDayKeys(end, 7)
    expect(keys).toHaveLength(7)
    expect(keys[0]).toBe('2026-08-20')
    expect(keys[keys.length - 1]).toBe('2026-08-26')
  })

  it('spans month boundaries without gaps', () => {
    const keys = buildUtcDayKeys(new Date('2026-03-02T00:00:00Z'), 4)
    expect(keys).toEqual(['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02'])
  })

  it('never produces fewer than one key', () => {
    expect(buildUtcDayKeys(new Date('2026-01-01T00:00:00Z'), 0)).toHaveLength(1)
  })
})

describe('chart series builders', () => {
  it('zero-fills days without marks and keeps known dates', () => {
    const keys = ['2026-08-24', '2026-08-25', '2026-08-26']
    const marks = new Map([['2026-08-25', { present: 3, late: 1, absent: 1 }]])
    expect(buildAttendanceSeries(keys, marks)).toEqual([
      { date: '2026-08-24', present: 0, late: 0, absent: 0 },
      { date: '2026-08-25', present: 3, late: 1, absent: 1 },
      { date: '2026-08-26', present: 0, late: 0, absent: 0 },
    ])
  })

  it('ignores out-of-window dates instead of inventing bars', () => {
    const marks = new Map([['1999-01-01', { present: 9, late: 0, absent: 0 }]])
    const series = buildAttendanceSeries(['2026-08-26'], marks)
    expect(series).toEqual([{ date: '2026-08-26', present: 0, late: 0, absent: 0 }])
  })

  it('zero-fills collections and rounds money to 2 decimals', () => {
    const amounts = new Map([
      ['2026-08-24', 1500.005],
      ['2026-08-25', 250],
    ])
    expect(
      buildCollectionsSeries(['2026-08-24', '2026-08-25', '2026-08-26'], amounts),
    ).toEqual([
      { date: '2026-08-24', amount: 1500.01 },
      { date: '2026-08-25', amount: 250 },
      { date: '2026-08-26', amount: 0 },
    ])
  })

  it('does not mutate the source map', () => {
    const amounts = new Map([['2026-08-24', 10]])
    buildCollectionsSeries(['2026-08-24'], amounts)
    expect([...amounts.entries()]).toEqual([['2026-08-24', 10]])
  })
})

describe('sortAttentionIssues', () => {
  const issue = (
    key: string,
    severity: AttentionIssue['severity'],
  ): AttentionIssue => ({
    key,
    severity,
    title: key,
    description: '',
    count: 1,
    href: '/students',
  })

  it('orders high before medium before low', () => {
    const sorted = sortAttentionIssues([
      issue('a', 'low'),
      issue('b', 'high'),
      issue('c', 'medium'),
      issue('d', 'low'),
    ])
    expect(sorted.map((i) => i.key)).toEqual(['b', 'c', 'a', 'd'])
  })

  it('keeps producer insertion order within a severity (stable ties)', () => {
    const input = [
      issue('m1', 'medium'),
      issue('m2', 'medium'),
      issue('h1', 'high'),
    ]
    expect(sortAttentionIssues(input).map((i) => i.key)).toEqual([
      'h1',
      'm1',
      'm2',
    ])
  })

  it('does NOT mutate the caller’s array', () => {
    const input = [issue('low1', 'low'), issue('high1', 'high')]
    const copy = [...input]
    sortAttentionIssues(input)
    expect(input).toEqual(copy)
  })

  it('handles empty institutes (no issues at all)', () => {
    expect(sortAttentionIssues([])).toEqual([])
  })
})

describe('mergeActivityItems', () => {
  const item = (
    id: string,
    kind: IntelligenceActivityItem['kind'],
    at: string,
  ): IntelligenceActivityItem => ({
    id,
    kind,
    text: id,
    at,
    href: '/students',
  })

  it('merges groups newest-first across kinds', () => {
    const merged = mergeActivityItems(
      [
        [item('adm', 'admission', '2026-08-20T10:00:00Z')],
        [item('pay', 'payment', '2026-08-24T10:00:00Z')],
        [item('exam', 'exam', '2026-08-22T10:00:00Z')],
      ],
      10,
    )
    expect(merged.map((i) => i.id)).toEqual(['pay', 'exam', 'adm'])
  })

  it('breaks timestamp ties deterministically (kind order, then id)', () => {
    const merged = mergeActivityItems(
      [
        [item('b-payment', 'payment', '2026-08-24T10:00:00Z')],
        [item('a-admission', 'admission', '2026-08-24T10:00:00Z')],
        [item('a-exam', 'exam', '2026-08-24T10:00:00Z')],
      ],
      10,
    )
    expect(merged.map((i) => i.id)).toEqual([
      'a-admission',
      'b-payment',
      'a-exam',
    ])
  })

  it('caps the feed to the requested limit (newest kept)', () => {
    const group = [
      item('x1', 'payment', '2026-08-26T01:00:00Z'),
      item('x2', 'payment', '2026-08-25T01:00:00Z'),
      item('x3', 'payment', '2026-08-24T01:00:00Z'),
    ]
    expect(mergeActivityItems([group], 2)).toHaveLength(2)
    expect(mergeActivityItems([group], 2)[0].id).toBe('x1')
  })

  it('returns an empty feed for an empty institute without mutating inputs', () => {
    const group: IntelligenceActivityItem[] = []
    expect(mergeActivityItems([group], 12)).toEqual([])
    expect(group).toEqual([])
  })
})

describe('roundMoney', () => {
  it('normalises float drift from summing NUMERIC strings', () => {
    expect(roundMoney(0.1 + 0.2)).toBe(0.3)
    expect(roundMoney(1234.561)).toBe(1234.56)
  })
})


