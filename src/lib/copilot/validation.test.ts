// ============================================================
// Unit tests for src/lib/copilot/validation.ts.
//
// Covers the three pure boundaries:
//   * validateMessage     — bounds the user's question,
//   * classifyIntent      — deterministic keyword domain routing,
//   * parseCopilotResponse — coerces raw model output into the typed
//     contract and rejects malformed payloads safely.
// ============================================================

import { describe, expect, test } from 'vitest'

import {
  classifyIntent,
  DEFAULT_ACTION_HREFS,
  MESSAGE_MAX_LENGTH,
  parseCopilotResponse,
  validateMessage,
} from './validation'
import { CopilotError } from './types'

describe('validateMessage', () => {
  test('rejects non-string values', () => {
    expect(validateMessage(undefined).error).toBe('message must be a string')
    expect(validateMessage(42).error).toBe('message must be a string')
    expect(validateMessage(null).error).toBe('message must be a string')
  })

  test('rejects empty questions', () => {
    const result = validateMessage('')
    expect(result.message).toBeNull()
    expect(result.error).toBe('message cannot be empty')
  })

  test('rejects whitespace-only questions', () => {
    const result = validateMessage('   \n\t  ')
    expect(result.message).toBeNull()
    expect(result.error).toBe('message cannot be empty')
  })

  test('rejects questions beyond the maximum length', () => {
    const tooLong = 'a'.repeat(MESSAGE_MAX_LENGTH + 1)
    const result = validateMessage(tooLong)
    expect(result.message).toBeNull()
    expect(result.error).toContain(`${MESSAGE_MAX_LENGTH}`)
  })

  test('accepts a question at exactly the maximum length', () => {
    const exact = 'a'.repeat(MESSAGE_MAX_LENGTH)
    const result = validateMessage(exact)
    expect(result.error).toBeNull()
    expect(result.message).toBe(exact)
  })

  test('trims surrounding whitespace from valid questions', () => {
    const result = validateMessage('  How is my institute doing?  ')
    expect(result.error).toBeNull()
    expect(result.message).toBe('How is my institute doing?')
  })
})

describe('classifyIntent', () => {
  test('falls back to overview only for generic questions', () => {
    expect(classifyIntent('How is my institute doing?')).toEqual(['overview'])
    expect(classifyIntent('Give me a business summary.')).toEqual(['overview'])
  })

  test('routes attendance questions to the attendance domain', () => {
    const domains = classifyIntent('Which batch has the lowest attendance?')
    expect(domains).toContain('attendance')
    // overview is always included as baseline context
    expect(domains).toContain('overview')
  })

  test('routes fee questions to the fees domain', () => {
    const domains = classifyIntent('Who owes the most fees?')
    expect(domains).toContain('fees')
    expect(domains).not.toContain('attendance')
  })

  test('routes exam questions to the exams domain', () => {
    const domains = classifyIntent('How did students perform in the latest exam?')
    expect(domains).toContain('exams')
  })

  test('routes follow-up questions to the followups domain', () => {
    const domains = classifyIntent('Which automations failed this week?')
    expect(domains).toContain('followups')
  })

  test('routes schedule questions to the schedule domain', () => {
    const domains = classifyIntent('What classes are happening today?')
    expect(domains).toContain('schedule')
    expect(domains).toContain('overview')
  })

  test('routes batch/timetable questions to the schedule domain', () => {
    const domains = classifyIntent('Show me the timetable for my batch')
    expect(domains).toContain('schedule')
  })

  test('returns multiple domains for mixed questions', () => {
    const domains = classifyIntent(
      'Which students have low attendance and pending fees?',
    )
    expect(domains).toContain('attendance')
    expect(domains).toContain('fees')
    expect(domains).toContain('students')
    expect(new Set(domains).size).toBeGreaterThanOrEqual(3)
  })

  test('always includes overview last, for deterministic ordering', () => {
    for (const question of [
      'Who owes the most fees?',
      'attendance',
      'How is my institute doing?',
    ]) {
      const domains = classifyIntent(question)
      expect(domains[domains.length - 1]).toBe('overview')
    }
  })

  test('is case-insensitive', () => {
    expect(classifyIntent('ATTENDANCE')).toContain('attendance')
    expect(classifyIntent('Fees outstanding')).toContain('fees')
  })
})

describe('parseCopilotResponse', () => {
  const VALID_JSON = JSON.stringify({
    summary: '3 students need attention today.',
    answer: 'Rahul Sharma has 62% attendance. Priya Das owes 18000.',
    insights: [
      { severity: 'high', title: 'Low attendance', description: '62% overall' },
    ],
    actions: [
      { label: 'Review attendance', type: 'attendance', href: '/attendance' },
    ],
  })

  test('accepts a well-formed model response and attaches retrieval domains', () => {
    const parsed = parseCopilotResponse(VALID_JSON, ['overview', 'students'])
    expect(parsed.summary).toBe('3 students need attention today.')
    expect(parsed.answer).toContain('Rahul Sharma')
    expect(parsed.insights[0]).toEqual({
      severity: 'high',
      title: 'Low attendance',
      description: '62% overall',
    })
    expect(parsed.actions[0]?.href).toBe('/attendance')
    // domains reflect what the SERVICE retrieved, not what the model claims
    expect(parsed.domains).toEqual(['overview', 'students'])
  })

  test('tolerates markdown code fences around the JSON object', () => {
    const fenced = '```json\n' + VALID_JSON + '\n```'
    const parsed = parseCopilotResponse(fenced, ['overview'])
    expect(parsed.summary).toBe('3 students need attention today.')
  })

  test('rejects structurally broken output with invalid_response (502)', () => {
    try {
      parseCopilotResponse('this is not json at all', ['overview'])
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(CopilotError)
      const copilotErr = err as CopilotError
      expect(copilotErr.code).toBe('invalid_response')
      expect(copilotErr.status).toBe(502)
    }
  })

  test('rejects non-object JSON payloads', () => {
    expect(() => parseCopilotResponse('[1,2,3]', ['overview'])).toThrow(
      /JSON object/,
    )
    expect(() => parseCopilotResponse('"just a string"', ['overview'])).toThrow(
      CopilotError,
    )
  })

  test('rejects an empty answer and summary', () => {
    const empty = JSON.stringify({ summary: '', answer: '' })
    expect(() => parseCopilotResponse(empty, ['overview'])).toThrow(/empty/)
  })

  test('derives summary from answer when the model omits it', () => {
    const noSummary = JSON.stringify({ answer: 'Collected 250000 this month.' })
    const parsed = parseCopilotResponse(noSummary, ['fees'])
    expect(parsed.summary).toBe('Collected 250000 this month.')
    expect(parsed.answer).toBe('Collected 250000 this month.')
  })

  test('coerces unknown severities to info and unknown action types to overview', () => {
    const raw = JSON.stringify({
      answer: 'ok',
      insights: [{ severity: 'catastrophic', title: 'X', description: '' }],
      actions: [{ label: 'Go', type: 'blockchain' }],
    })
    const parsed = parseCopilotResponse(raw, [])
    expect(parsed.insights[0]?.severity).toBe('info')
    expect(parsed.actions[0]?.type).toBe('overview')
  })

  test('replaces missing or non-path hrefs with deterministic defaults', () => {
    const raw = JSON.stringify({
      answer: 'ok',
      actions: [
        { label: 'A', type: 'fees', href: 'https://evil.example.com' },
        { label: 'B', type: 'followups' },
      ],
    })
    const parsed = parseCopilotResponse(raw, [])
    expect(parsed.actions[0]?.href).toBe(DEFAULT_ACTION_HREFS['fees'])
    expect(parsed.actions[1]?.href).toBe(DEFAULT_ACTION_HREFS['followups'])
    // never lets an absolute URL through into the UI
    for (const action of parsed.actions) {
      expect(action.href.startsWith('/')).toBe(true)
    }
  })

  test('caps insights at 8 and actions at 6 regardless of model output size', () => {
    const insights = Array.from({ length: 20 }, (_, i) => ({
      severity: 'low',
      title: `Insight ${i}`,
      description: '',
    }))
    const actions = Array.from({ length: 20 }, (_, i) => ({
      label: `Action ${i}`,
      type: 'student',
      href: '/students',
    }))
    const raw = JSON.stringify({ answer: 'ok', insights, actions })
    const parsed = parseCopilotResponse(raw, [])
    expect(parsed.insights).toHaveLength(8)
    expect(parsed.actions).toHaveLength(6)
  })

  test('skips insight/action entries without usable titles or labels', () => {
    const raw = JSON.stringify({
      answer: 'ok',
      insights: [
        { severity: 'high', description: 'no title' },
        { severity: 'high', title: 'Kept', description: '' },
        'garbage-string',
      ],
      actions: [
        { type: 'fees' },
        { label: 'Kept action', type: 'fees' },
      ],
    })
    const parsed = parseCopilotResponse(raw, [])
    expect(parsed.insights.map((i) => i.title)).toEqual(['Kept'])
    expect(parsed.actions.map((a) => a.label)).toEqual(['Kept action'])
  })

  test('truncates over-long model fields to the contract caps', () => {
    const raw = JSON.stringify({
      summary: 'x'.repeat(500),
      answer: 'y'.repeat(5000),
    })
    const parsed = parseCopilotResponse(raw, [])
    expect(parsed.summary.length).toBeLessThanOrEqual(200)
    expect(parsed.answer.length).toBeLessThanOrEqual(2000)
  })

  test('rejects completely empty model output', () => {
    expect(() => parseCopilotResponse('', ['overview'])).toThrow(CopilotError)
  })
})
