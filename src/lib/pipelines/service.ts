// ============================================================
// Pipelines service — default coaching pipeline management.
//
// Phase 2B Task 3, Part A. Migration 042 explicitly deferred
// default coaching stages to "the application layer (a 'create
// default pipeline' action) in a later Phase 2B task" — this is
// that action.
//
// Design constraints:
//   - account-scoped: every query filters by the authenticated
//     caller's accountId (never client-supplied),
//   - idempotent: repeated execution never creates a second
//     default pipeline and never duplicates stages,
//   - non-destructive: existing user-created pipelines are never
//     touched; even inside the default pipeline, existing stages
//     (renamed/recoloured/reordered by the team) are preserved —
//     only genuinely missing stage names are added.
//
// Identification strategy: the default pipeline is identified by
// its reserved name within the account. The name is treated as a
// system marker; if an account already has a same-named pipeline
// it is adopted as the default rather than duplicated.
//
// RLS note: pipelines/pipeline_stages writes require admin+ under
// migration 017, so this service must only be invoked from
// admin-gated contexts (the ensure-default API route enforces
// requireRole('admin')).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

export const DEFAULT_COACHING_PIPELINE_NAME = 'Coaching Admissions';

export interface DefaultStageSpec {
  name: string;
  color: string;
  position: number;
}

/**
 * Spec-defined coaching funnel. Names follow the product spec;
 * colors reuse the palette already used across the pipelines UI.
 */
export const DEFAULT_COACHING_STAGES: readonly DefaultStageSpec[] = [
  { name: 'New Lead', color: '#3b82f6', position: 0 },
  { name: 'Contacted', color: '#0ea5e9', position: 1 },
  { name: 'Qualified', color: '#eab308', position: 2 },
  { name: 'Counselling Scheduled', color: '#f97316', position: 3 },
  { name: 'Counselling Done', color: '#a855f7', position: 4 },
  { name: 'Interested', color: '#14b8a6', position: 5 },
  { name: 'Follow-up', color: '#f59e0b', position: 6 },
  { name: 'Admitted', color: '#22c55e', position: 7 },
  { name: 'Lost', color: '#ef4444', position: 8 },
] as const;

export interface StageLike {
  name: string;
}

/**
 * Pure planner — returns the desired stages whose names do not
 * exist yet in `existing`. Unit-testable without a database.
 */
export function planStageSync(
  existing: readonly StageLike[],
  desired: readonly DefaultStageSpec[] = DEFAULT_COACHING_STAGES,
): DefaultStageSpec[] {
  const present = new Set(existing.map((stage) => stage.name));
  return desired.filter((stage) => !present.has(stage.name));
}

function throwIfError(
  error: { message?: string } | null,
  fallback: string,
): void {
  if (error) throw new Error(error.message ?? fallback);
}

export interface EnsurePipelineResult {
  pipelineId: string;
  /** True when the default pipeline was created by this call. */
  created: boolean;
  /** Names of stages added by this call (empty when fully synced). */
  stagesAdded: string[];
}

/**
 * Create or repair the account's default coaching pipeline.
 *
 * Safe to call repeatedly: the second call finds the existing
 * pipeline, plans the stage diff, and inserts nothing when all
 * nine stages already exist.
 */
export async function ensureDefaultCoachingPipeline(
  db: SupabaseClient,
  accountId: string,
  userId: string,
): Promise<EnsurePipelineResult> {
  // Adopt-or-create the reserved-name pipeline for this account.
  const { data: existing, error: findError } = await db
    .from('pipelines')
    .select('id')
    .eq('account_id', accountId)
    .eq('name', DEFAULT_COACHING_PIPELINE_NAME)
    .maybeSingle();
  throwIfError(findError, 'Failed to look up the default coaching pipeline');

  let pipelineId: string;
  let created = false;

  if (existing?.id) {
    pipelineId = existing.id;
  } else {
    const { data: inserted, error: insertError } = await db
      .from('pipelines')
      .insert({
        account_id: accountId,
        user_id: userId,
        name: DEFAULT_COACHING_PIPELINE_NAME,
      })
      .select('id')
      .single();
    throwIfError(insertError, 'Failed to create the default coaching pipeline');
    pipelineId = inserted!.id;
    created = true;
  }

  // Sync stages — add only what is missing, preserve everything else.
  const { data: stages, error: stagesError } = await db
    .from('pipeline_stages')
    .select('name')
    .eq('pipeline_id', pipelineId);
  throwIfError(stagesError, 'Failed to load the default pipeline stages');

  const missing = planStageSync(stages ?? []);
  if (missing.length > 0) {
    const { error: insertStagesError } = await db
      .from('pipeline_stages')
      .insert(missing.map((stage) => ({ ...stage, pipeline_id: pipelineId })));
    throwIfError(insertStagesError, 'Failed to create the default pipeline stages');
  }

  return { pipelineId, created, stagesAdded: missing.map((s) => s.name) };
}