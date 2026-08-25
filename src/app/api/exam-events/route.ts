import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  ExamsConflictError,
  ExamsValidationError,
  createExam,
  listExams,
  type CreateExamInput,
} from '@/lib/exams/service'

/**
 * GET /api/exam-events - account-scoped exam event list, newest exam
 * date first. Optional ?batchId=<uuid> narrows to one batch.
 *
 * NOTE: distinct resource from the coaching CATALOG /api/exams
 * (migration 041). Exam events are dated tests assigned to a batch.
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const search = new URL(request.url).searchParams
    const batchId = search.get('batchId')

    const exams = await listExams(supabase, accountId, { batchId })
    return NextResponse.json({ exams })
  } catch (error) {
    return toErrorResponse(error)
  }
}

/** POST /api/exam-events - create one exam with its subjects (201). */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const exam = await createExam(
      supabase,
      accountId,
      userId,
      body as CreateExamInput,
    )
    return NextResponse.json({ exam }, { status: 201 })
  } catch (error) {
    if (error instanceof ExamsValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    if (error instanceof ExamsConflictError) {
      return NextResponse.json({ error: error.message }, { status: 409 })
    }
    return toErrorResponse(error)
  }
}