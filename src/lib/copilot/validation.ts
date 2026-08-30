// ============================================================
// AI Copilot — validation (pure, no I/O).
//
// Two jobs:
//   1. bound the USER'S question before any retrieval / generation;
//   2. parse + coerce the MODEL'S raw output into the typed
//      `CopilotResponse` contract — never trusting arbitrary text.
//
// Failure is safe and deterministic: malformed model output becomes a
// controlled `invalid_response` error (the route never leaks provider
// internals), and the UI never receives anything it can't render.
// ============================================================

import type {
  CopilotAction,
  CopilotActionType,
  CopilotDomain,
  CopilotInsight,
  CopilotResponse,
  CopilotSeverity,
} from './types'
import { CopilotError } from './types'

// ------------------------------------------------------------
// User question bounds
// ------------------------------------------------------------

export const MESSAGE_MAX_LENGTH = 2000

/**
 * Validate the client's question. Returns `{ message }` on success
 * (trimmed) or `{ error }` on failure. Same null-or-error shape as
 * the rest of the repo's validators, tightened for a single string.
 */
export function validateMessage(
  value: unknown,
): { message: string; error: null } | { message: null; error: string } {
  if (typeof value !== 'string') {
    return { message: null, error: 'message must be a string' }
  }
  const trimmed = value.trim()
  if (trimmed === '') {
    return { message: null, error: 'message cannot be empty' }
  }
  if (trimmed.length > MESSAGE_MAX_LENGTH) {
    return {
      message: null,
      error: `message must be at most ${MESSAGE_MAX_LENGTH} characters`,
    }
  }
  return { message: trimmed, error: null }
}

// ------------------------------------------------------------
// Model output → typed contract
// ------------------------------------------------------------

/** Severity coercion — anything unknown falls back to 'info'. */
const SEVERITIES = new Set(['high', 'medium', 'low', 'info'])

/** Action-type coercion — anything unknown falls back to 'overview'. */
const ACTION_TYPES = new Set([
  'student',
  'attendance',
  'fees',
  'exams',
  'followups',
  'schedule',
  'overview',
])

const MAX_INSIGHTS = 8
const MAX_ACTIONS = 6
const SUMMARY_FALLBACK_MAX = 140

/** Deterministic default deep link per action type, used when the
 *  model omits or mangles `href`. Every target is an EXISTING route. */
export const DEFAULT_ACTION_HREFS: Record<string, string> = {
  student: '/students',
  attendance: '/attendance',
  fees: '/students',
  exams: '/exams',
  followups: '/follow-up-queue',
  schedule: '/schedule',
  overview: '/overview',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function coerceString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '') return null
  return trimmed.slice(0, max)
}

// ------------------------------------------------------------
// Intent classification patterns (deterministic keyword routing)
// ------------------------------------------------------------

/**
 * Transparent keyword/phrase patterns for intent/domain routing.
 * Multiple domains can match a single question.
 * The fallback (no match) is `overview`.
 */
export const INTENT_PATTERNS: ReadonlyArray<{
  domain: CopilotDomain
  terms: readonly string[]
}> = [
  {
    domain: 'attendance',
    terms: [
      'attendance', 'attend', 'present', 'absent', 'late', 'absentee',
      'below 7', 'below 8', '75%', 'roster', 'session',
    ],
  },
  {
    domain: 'fees',
    terms: [
      'fee', 'fees', 'outstanding', 'collected',
      'payment', 'payments', 'balance', 'owed', 'payable',
      'due', 'arrears', 'how much',
    ],
  },
  {
    domain: 'exams',
    terms: [
      'exam', 'exams', 'result', 'results', 'test', 'tests', 'score',
      'scores', 'performance', 'marks', 'percentage', 'scored',
      'passed', 'fail', 'topper', 'best',
    ],
  },
  {
    domain: 'followups',
    terms: [
      'follow', 'followup', 'pending', 'overdue', 'contact',
      'callback', 'reach out', 'automation',
    ],
  },
  {
    domain: 'students',
    terms: [
      'student', 'students', 'attention', 'risk', 'risky',
      'inactive', 'dropping', 'cancelled', 'no activity',
    ],
  },
  {
    domain: 'schedule',
    terms: [
      'schedule', 'class', 'classes', 'timetable', 'session', 'sessions',
      'today', 'upcoming', 'next class', 'batch class', 'batch today',
      'what time', 'when is', 'cancelled class',
    ],
  },
]

/**
 * Deterministically classify a question into one or more retrieval
 * domains. Pure — no I/O, fully unit-testable.
 */
export function classifyIntent(question: string): CopilotDomain[] {
  const lower = question.toLowerCase()
  const matched = new Set<CopilotDomain>()
  for (const { domain, terms } of INTENT_PATTERNS) {
    if (terms.some((t) => lower.includes(t))) {
      matched.add(domain)
    }
  }
  // overview is always included for baseline context
  matched.add('overview')
  return Array.from(matched)
}

// ------------------------------------------------------------
// Model output → typed contract
// ------------------------------------------------------------

/**
 * Parse the model's raw text output into a validated `CopilotResponse`.
 *
 * The model is instructed to emit a JSON object. We tolerate markdown
 * code fences and stray whitespace, then validate every field. Unknown
 * / out-of-range values are coerced to safe defaults — but a structurally
 * broken payload throws a `CopilotError` (code `invalid_response`).
 *
 * `domains` is set by the service AFTER parsing (it reflects what was
 * retrieved, not what the model claims).
 */
export function parseCopilotResponse(
  raw: string,
  domains: CopilotDomain[],
): CopilotResponse {
  const json = stripAndParse(raw)
  if (!isRecord(json)) {
    throw new CopilotError('Model did not return a JSON object.', {
      code: 'invalid_response',
      status: 502,
    })
  }

  const summary = coerceString(json['summary'], 200) ?? ''
  const answer =
    coerceString(json['answer'], 2000) ??
    coerceString(json['summary'], 2000) ??
    ''

  if (answer === '' && summary === '') {
    throw new CopilotError('Model returned an empty answer.', {
      code: 'invalid_response',
      status: 502,
    })
  }

  return {
    summary: summary || answer.slice(0, SUMMARY_FALLBACK_MAX),
    answer,
    insights: parseInsights(json['insights']),
    actions: parseActions(json['actions']),
    domains,
  }
}

function stripAndParse(raw: string): unknown {
  const text = raw
    .replace(/```(?:json|JSON)?\s*/gi, '')
    .replace(/```/g, '')
    .trim()
  if (text === '') {
    throw new CopilotError('Model returned an empty response.', {
      code: 'invalid_response',
      status: 502,
    })
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new CopilotError('Model response was not valid JSON.', {
      code: 'invalid_response',
      status: 502,
    })
  }
}

function parseInsights(value: unknown): CopilotInsight[] {
  if (!Array.isArray(value)) return []
  const out: CopilotInsight[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    const rawSeverity = item['severity']
    const severity: CopilotSeverity =
      typeof rawSeverity === 'string' && SEVERITIES.has(rawSeverity)
        ? (rawSeverity as CopilotSeverity)
        : 'info'
    const title = coerceString(item['title'], 100)
    if (title === null) continue
    const description = coerceString(item['description'], 300) ?? ''
    out.push({ severity, title, description })
    if (out.length >= MAX_INSIGHTS) break
  }
  return out
}

function parseActions(value: unknown): CopilotAction[] {
  if (!Array.isArray(value)) return []
  const out: CopilotAction[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    const label = coerceString(item['label'], 80)
    if (label === null) continue
    const rawType = item['type']
    const type: CopilotActionType =
      typeof rawType === 'string' && ACTION_TYPES.has(rawType)
        ? (rawType as CopilotActionType)
        : 'overview'
    const rawHref = item['href']
    const href =
      typeof rawHref === 'string' && rawHref.trim().startsWith('/')
        ? rawHref.trim().slice(0, 200)
        : DEFAULT_ACTION_HREFS[type]
    out.push({ label, type, href })
    if (out.length >= MAX_ACTIONS) break
  }
  return out
}