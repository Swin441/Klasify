// ============================================================
// AI Actions — deterministic plan selection (PURE, no I/O).
//
// Candidate pools are fetched elsewhere (src/lib/ai-actions/service.ts)
// straight from authoritative account data. This module only selects,
// caps and labels targets with transparent rules — no LLM output is
// involved anywhere, so a plan can never contain a student Klasify's
// own queries did not return.
// ============================================================

import type { AiAction, AiActionTarget } from './types';
import { FOLLOW_UP_DUE_HOURS, MAX_TARGETS } from './validation';
import type { ActionDomain, ActionIntentType } from './validation';

/** One selectable student row prepared by the service loaders. */
export interface CandidateStudent {
  admissionId: string
  studentName: string | null
  batchName: string | null
  /** Human-readable justification shown in review, e.g. "62% attendance". */
  metric: string
}

export interface PlanDraftSuccess {
  kind: 'success'
  actions: AiAction[]
}

export interface PlanDraftExceeded {
  /** More candidates than the bulk-action ceiling — refuse to draft. */
  kind: 'exceeded'
  matchCount: number
  maxTargets: number
}

export type PlanDraft = PlanDraftSuccess | PlanDraftExceeded

export interface PlannerPools {
  domain: ActionDomain | null
  feeCandidates: CandidateStudent[]
  attendanceCandidates: CandidateStudent[]
}

function capMetric(metric: string): string {
  return metric.slice(0, 120);
}

function toTarget(c: CandidateStudent): AiActionTarget {
  return {
    admissionId: c.admissionId,
    studentName: c.studentName?.slice(0, 160) ?? null,
    batchName: c.batchName?.slice(0, 160) ?? null,
    metric: capMetric(c.metric),
  };
}

/**
 * Select the target list for one request. Returns null when the
 * detected domain has no matching candidates (nothing actionable).
 *
 * Only the pool named by `domain` is used — a fees question NEVER
 * drafts attendance targets and vice versa.
 */
export function selectTargets(
  pools: PlannerPools,
): { kind: 'empty' } | { kind: 'selected'; targets: AiActionTarget[] } {
  const source =
    pools.domain === 'fees'
      ? pools.feeCandidates
      : pools.domain === 'attendance'
        ? pools.attendanceCandidates
        : [];
  // Dedupe defensively on admission id (loaders already key rows, but
  // overlapping future sources must never double-send to one student).
  const seen = new Set<string>();
  const targets: AiActionTarget[] = [];
  for (const candidate of source) {
    if (!candidate.admissionId || seen.has(candidate.admissionId)) continue;
    seen.add(candidate.admissionId);
    targets.push(toTarget(candidate));
  }
  if (targets.length === 0) return { kind: 'empty' };
  return { kind: 'selected', targets };
}

/**
 * Build the single-action plan payload for one detected intent.
 * Bulk guard: matching MORE than MAX_TARGETS students refuses loudly —
 * callers surface "N students match… refine your criteria".
 */
export function buildPlanActions(params: {
  actionType: ActionIntentType
  pools: PlannerPools
  reason: string
  now?: Date
}): PlanDraft | null {
  const { actionType, pools, reason, now = new Date() } = params;
  const selected = selectTargets(pools);
  if (selected.kind === 'empty') return null;
  if (selected.targets.length > MAX_TARGETS) {
    return {
      kind: 'exceeded',
      matchCount: selected.targets.length,
      maxTargets: MAX_TARGETS,
    };
  }

  const proposedDueAt =
    actionType === 'create_follow_up'
      ? new Date(now.getTime() + FOLLOW_UP_DUE_HOURS * 3_600_000).toISOString()
      : null;

  const base =
    actionType === 'create_follow_up' ? 'Create follow-up tasks' : 'Send WhatsApp reminder';

  const actions: AiAction[] = [
    actionType === 'create_follow_up'
      ? {
          type: 'create_follow_up',
          reason: `${base}: ${reason}`.slice(0, 300),
          targets: selected.targets,
          proposedDueAt,
        }
      : {
          type: 'send_whatsapp_template',
          reason: `${base}: ${reason}`.slice(0, 300),
          targets: selected.targets,
          proposedDueAt: null,
          templateId: null,
          templateName: null,
          templateLanguage: null,
          templateCandidates: [],
        },
  ];

  return { kind: 'success', actions };
}

