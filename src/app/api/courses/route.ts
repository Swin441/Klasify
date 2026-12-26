import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  listCourses,
  createCourse,
  type CourseInput,
  CoachingValidationError,
} from '@/lib/coaching/service'

export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { searchParams } = new URL(request.url)
    const query = searchParams.get('q') || undefined
    const courses = await listCourses(supabase, accountId, { query })
    return NextResponse.json({ data: courses })
  } catch (error) {
    return NextResponse.json({ data: [], error: toErrorResponse(error) }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('agent')
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const course = await createCourse(supabase, accountId, body as CourseInput)
    return NextResponse.json({ course }, { status: 201 })
  } catch (error) {
    if (error instanceof CoachingValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    return toErrorResponse(error)
  }
}
