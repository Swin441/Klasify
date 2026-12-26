import { NextResponse } from 'next/server'

export async function GET() {
  const token = crypto.randomUUID()

  const response = NextResponse.json({ csrfToken: token })

  // httpOnly: false so the browser can read it via document.cookie
  // for attaching to state-changing requests as the x-csrf-token header.
  response.cookies.set('csrf_token', token, {
    httpOnly: false,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
  })

  return response
}