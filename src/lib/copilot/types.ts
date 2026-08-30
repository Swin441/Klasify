// ============================================================
// AI Copilot — Phase 12 types.
//
// The controlled-retrieval contract between the Copilot service
// and the UI (GET/POST /api/copilot). Nothing here is trusted from
// the model as-is — `parseCopilotResponse` in ./validation.ts
// coerces raw model output into these shapes, and `validateMessage`
// bounds the user input before any retrieval or generation.
// ============================================================

/** The deterministic retrieval domains the intent router can pick. */
export const COPILOT_DOMAINS = [
  'overview',
  'students',
  'attendance',
  'fees',
  'exams',
  'followups',
  'schedule',
] as const

export type CopilotDomain = (typeof COPILOT_DOMAINS)[number]

/** Read-only list — for tests and machine iteration. */
export const COPILOT_DOMAINS_LIST: readonly CopilotDomain[] = COPILOT_DOMAINS

/** Severity vocabulary the model may emit inside `insights`. */
export type CopilotSeverity = 'high' | 'medium' | 'low' | 'info'

/** Action types the UI uses to render a deep link into a workflow. */
export type CopilotActionType =
  | 'student'
  | 'attendance'
  | 'fees'
  | 'exams'
  | 'followups'
  | 'schedule'
  | 'overview'

/** One risk/attention insight card rendered under the answer. */
export interface CopilotInsight {
  severity: CopilotSeverity
  title: string
  description: string
}

/** One actionable deep link into an existing Klasify workflow. */
export interface CopilotAction {
  label: string
  type: CopilotActionType
  href: string
}

/**
 * The validated model answer. `summary`, `answer`, `insights` and
 * `actions` come from the LLM (coerced + bounded); `domains` is added
 * by the service to tell the UI which retrieval domains powered this
 * turn. No provider internals, keys, prompt text or cross-tenant data
 * ever reach this shape.
 */
export interface CopilotResponse {
  summary: string
  answer: string
  insights: CopilotInsight[]
  actions: CopilotAction[]
  /** Domains actually retrieved for this turn (service-computed). */
  domains: CopilotDomain[]
}

/**
 * Typed error for the Copilot domain — mirrors the `AiError`
 * convention (`code` + `status` mapped to HTTP by the route). Distinct
 * class so the route can map Copilot-specific failures separately
 * from provider failures.
 */
export class CopilotError extends Error {
  readonly code: string
  readonly status: number
  constructor(
    message: string,
    opts: { code?: string; status?: number } = {},
  ) {
    super(message)
    this.name = 'CopilotError'
    this.code = opts.code ?? 'copilot_error'
    this.status = opts.status ?? 500
  }
}