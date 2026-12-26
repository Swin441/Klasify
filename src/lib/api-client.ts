/**
 * Thin fetch wrapper that automatically attaches the CSRF token to
 * state-changing requests (POST/PUT/PATCH/DELETE) targeting /api/ routes.
 *
 * The Double-Submit Cookie pattern requires:
 *  - The client reads the `csrf_token` cookie (set by GET /api/csrf-token).
 *  - The client sends the same value in the `x-csrf-token` header.
 * Middleware compares the two and rejects mismatches with 403.
 *
 * If the cookie is missing, we fetch /api/csrf-token first to obtain it,
 * then retry the original request.
 */

const CSRF_COOKIE_NAME = 'csrf_token'
const CSRF_HEADER_NAME = 'x-csrf-token'

function getCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null
  const match = document.cookie.match(
    new RegExp(`(?:^|; )${CSRF_COOKIE_NAME}=([^;]*)`)
  )
  return match ? match[1] : null
}

async function ensureCsrfToken(): Promise<string | null> {
  const existing = getCsrfCookie()
  if (existing) return existing

  try {
    const res = await fetch('/api/csrf-token', { credentials: 'same-origin' })
    if (!res.ok) return null
    const body = (await res.json()) as { csrfToken?: string }
    return body.csrfToken ?? null
  } catch {
    return null
  }
}

/**
 * Wraps `fetch` to auto-attach CSRF tokens to mutating API calls.
 * Use this instead of raw `fetch()` for dashboard API mutations.
 */
export async function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(
    (init.method || 'GET').toUpperCase()
  )
  const isApiRoute =
    typeof input === 'string' && input.startsWith('/api/') &&
    !input.startsWith('/api/v1/') &&
    !input.includes('/webhook')

  const headers = { ...init.headers } as Record<string, string>

  if (isMutating && isApiRoute) {
    const token = await ensureCsrfToken()
    if (token) {
      headers[CSRF_HEADER_NAME] = token
    }
  }

  return fetch(input, { ...init, headers })
}

