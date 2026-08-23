import { describe, expect, it } from 'vitest'
import {
  DEFAULT_COACHING_PIPELINE_NAME,
  DEFAULT_COACHING_STAGES,
  planStageSync,
} from './service'

describe('default coaching pipeline', () => {
  it('defines the nine spec stages in order', () => {
    expect(DEFAULT_COACHING_STAGES.map((s) => s.name)).toEqual([
      'New Lead',
      'Contacted',
      'Qualified',
      'Counselling Scheduled',
      'Counselling Done',
      'Interested',
      'Follow-up',
      'Admitted',
      'Lost',
    ])
  })

  it('uses the reserved pipeline name', () => {
    expect(DEFAULT_COACHING_PIPELINE_NAME).toBe('Coaching Admissions')
  })

  it('plans all stages when none exist', () => {
    const missing = planStageSync([])
    expect(missing).toHaveLength(9)
    expect(missing.map((s) => s.name)).toEqual(
      DEFAULT_COACHING_STAGES.map((s) => s.name),
    )
  })

  it('plans nothing when every stage already exists (idempotent)', () => {
    const existing = DEFAULT_COACHING_STAGES.map((s) => ({ name: s.name }))
    expect(planStageSync(existing)).toEqual([])
  })

  it('plans only the genuinely missing stages', () => {
    const existing = [
      { name: 'New Lead' },
      { name: 'Contacted' },
      { name: 'Qualified' },
    ]
    const missing = planStageSync(existing)
    expect(missing.map((s) => s.name)).toEqual([
      'Counselling Scheduled',
      'Counselling Done',
      'Interested',
      'Follow-up',
      'Admitted',
      'Lost',
    ])
  })

  it('preserves custom/renamed stages (only missing names are added)', () => {
    const existing = [
      { name: 'New Lead' },
      { name: 'Renamed Stage' }, // user-renamed — must be preserved, not re-added
    ]
    const missing = planStageSync(existing)
    expect(missing.some((s) => s.name === 'Renamed Stage')).toBe(false)
    expect(missing.map((s) => s.name)).not.toContain('New Lead')
  })

  it('is case-sensitive on stage names (exact match only)', () => {
    const existing = [{ name: 'new lead' }]
    const missing = planStageSync(existing)
    expect(missing.map((s) => s.name)).toContain('New Lead')
  })
})