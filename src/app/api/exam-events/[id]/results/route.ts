import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  ExamsConflictError,
  ExamsNotFoundError,
  ExamsValidationError,
  saveExamResults,
  type SaveExamResultsInput,
} from '@/lib/exams/service'
// Phase 10: automation evaluation runs AFTER the authoritative save.
import { evaluateExamResultsSaved } from '@/lib/smart-followups/triggers'

interface RouteContext {
  params: Promise<{ id: string }>
}

interface RouteError {
  error: string
}

function handleError(error: unknown): NextResponse {
  if (error instanceof ExamsValidationError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 400 })
  }
  if (error instanceof ExamsNotFoundError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 404 })
  }
  if (error instanceof ExamsConflictError) {
    return NextResponse.json({ error: error.message } as RouteError, { status: 409 })
  }
  return toErrorResponse(error)
}

/**
 * PUT /api/exam-events/[id]/results - upsert marks/absences for one
 * exam. The service validates every admission against the exam's
 * batch and every mark against its subject maximum; existing results
 * update in place (never a delete-all). Responds with the fresh
 * authoritative result rows.
 */
export async function PUT(
  request: Request,
  { params }: RouteContext,
) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const { id } = await params

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'Invalid JSON' } as RouteError,
        { status: 400 },
      )
    }

    const saved = await saveExamResults(
      supabase,
      accountId,
      userId,
      id,
      body as SaveExamResultsInput,
    )

    // Smart follow-ups (Phase 10): evaluate ONLY after results were
    // saved. Failures are logged and never break the response.
    try {
      await evaluateExamResultsSaved(supabase, accountId, userId, {
        examEventId: id,
        results: saved.results.map((row) => ({
          admissionId: row.admission_id,
          absent: row.absent,
        })),
      });
    } catch (automationError) {
      console.error('[automations] exam result evaluation failed:', automationError)
    }

    return NextResponse.json(saved)
  } catch (error) {
    return handleError(error)
  }
}
