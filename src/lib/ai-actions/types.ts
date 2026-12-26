// ============================================================
// AI Actions domain — shared types (Phase 13).
//
// A plan is the ONLY bridge between "what the AI suggests" and
// "what Klasify executes". Every proposal is persisted server-side,
// shown to a human verbatim, and executed only after an explicit
// approval claim.
// ============================================================

/** Supported operational action vocabulary for Phase 13 (MVP). */
export type AiActionType = 'create_follow_up' | 'send_whatsapp_template'

export const AI_ACTION_TYPES: readonly AiActionType[] = [
  'create_follow_up',
  'send_whatsapp_template',
]

/** Full lifecycle status vocabulary of `ai_action_plans`. */
export type AiActionPlanStatus =
  | 'pending'
  | 'approved'
  | 'executing'
  | 'completed'
  | 'partially_completed'
  | 'failed'
  | 'cancelled'
  | 'expired'

/**
 * One selected student inside a proposed plan. Targets are captured
 * from AUTHORITATIVE account data at proposal time and re-verified
 * against the database at execution time — stale or foreign rows are
 * skipped, never trusted.
 */
export interface AiActionTarget {
  admissionId: string
  studentName: string | null
  batchName: string | null
  /** Human-readable justification rendered in review UI, e.g. "62% attendance". */
  metric: string
}

interface AiActionBase {
  type: AiActionType
  reason: string
  targets: AiActionTarget[]
  /** Server-proposed due date (ISO) for follow-up creation. */
  proposedDueAt: string | null
}

export interface CreateFollowUpAction extends AiActionBase {
  type: 'create_follow_up'
}

export interface SendWhatsAppTemplateAction extends AiActionBase {
  type: 'send_whatsapp_template'
  /**
   * Resolved ONLY server-side from the account's own APPROVED
   * templates. Null until the reviewer picks one among candidates —
   * the model never names a template.
   */
  templateId: string | null
  templateName: string | null
  templateLanguage: string | null
  /** Approved+valid options surfaced for reviewer selection. */
  templateCandidates: TemplateCandidate[]
}

export interface TemplateCandidate {
  id: string
  name: string
  language: string
}

export type AiAction = CreateFollowUpAction | SendWhatsAppTemplateAction

/** Payload persisted into `ai_action_plans.plan`. */
export interface AiActionPlanPayload {
  actions: AiAction[]
}

/** Per-target execution outcome recorded after approval. */
export interface AiActionResultItem {
  admissionId: string
  studentName: string | null
  ok: boolean
  /** Follow-up id created, or WhatsApp provider message id where available. */
  referenceId: string | null
  errorMessage: string | null
}

/** Payload persisted into `ai_action_plans.result`. */
export interface AiActionExecutionResult {
  total: number
  succeeded: number
  failed: number
  items: AiActionResultItem[]
}

/** Wire shape returned by GET /api/ai-actions and used by review UI. */
export interface AiActionPlanRecord {
  id: string
  status: AiActionPlanStatus
  requestText: string
  payload: AiActionPlanPayload
  result: AiActionExecutionResult | null
  errorMessage: string | null
  createdAt: string
  approvedAt: string | null
  executedAt: string | null
  cancelledAt: string | null
  expiresAt: string
  isExpired: boolean
}

/** Copilot companion response block pointing at a drafted plan. */
export interface CopilotPlanPointer {
  planId: string
  summary: string
  targetCount: number
}

export class AiActionError extends Error {
  readonly code:
    | 'invalid_input'
    | 'not_found'
    | 'not_actionable'
    | 'invalid_response'
    | 'plan_not_pending'
    | 'plan_expired'
    | 'target_limit'
    | 'no_templates'
    | 'forbidden'
    | 'provider_error'

  readonly status: number

  constructor(
    code: AiActionError['code'],
    message: string,
    status = 400,
  ) {
    super(message)
    this.name = 'AiActionError'
    this.code = code
    this.status = status
  }
}
