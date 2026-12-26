import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

export async function proxy(request: NextRequest) {
  // ------------------------------------------------------------
  // Nonce-based strict CSP (Next.js "Content Security Policy" guide).
  //
  // The App Router cannot run under `script-src 'self'` alone: it streams
  // the RSC payload as inline `self.__next_f.push(...)` scripts, and the
  // theme-boot <Script> in the root layout is inline as well. The supported
  // pattern is a per-request nonce: set the nonce + CSP on the REQUEST
  // headers below and Next.js stamps the nonce onto its own framework
  // scripts, the inline flight-data scripts, and any <Script> component
  // that receives a `nonce` prop, during SSR. 'strict-dynamic' then lets
  // the nonce'd runtime inject further scripts. Dev additionally needs
  // 'unsafe-eval' (React reconstructs server stacks via eval in dev).
  // ------------------------------------------------------------
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64')
  const isDev = process.env.NODE_ENV === 'development'
  const cspHeaderValue = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    // CSP nonces/hashes cannot cover `style="..."` attributes, which the
    // UI relies on for dynamic colours (tag dots, theme swatches, charts,
    // the print-receipt CSS). script-src above stays strict — this only
    // restores the app's long-standing style-src so those keep working.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https://*.supabase.co",
    "font-src 'self' data:",
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ')

  // Must live on the REQUEST headers for Next.js to pick the nonce up
  // during SSR. Mutating `request.headers` directly is deliberate: the
  // Supabase session-refresh path below mutates `request.cookies` (which
  // is backed by these same headers) and then rebuilds supabaseResponse
  // via NextResponse.next({ request }) — pre-snapshotting with
  // new Headers() would silently drop both the rotated auth cookies and
  // the nonce.
  request.headers.set('x-nonce', nonce)
  request.headers.set('Content-Security-Policy', cspHeaderValue)

  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) => {
            supabaseResponse.cookies.set(name, value, options)
          })
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()

  // getUser() transparently refreshes an expired access token, which
  // ROTATES the refresh token and writes the new cookies onto
  // `supabaseResponse` via setAll() above. Any response we return in
  // place of `supabaseResponse` (every redirect / JSON branch below)
  // is a fresh object that does NOT carry those Set-Cookie headers, so
  // the rotated token never reaches the browser. The next request then
  // replays the old, now-consumed refresh token, the refresh fails, and
  // the session wedges — the user gets a broken reload after idling and
  // can only recover by manually clearing cookies (issue #288). Copy the
  // refreshed cookies onto whatever response we hand back to fix that.
  const withRefreshedCookies = <T extends NextResponse>(response: T): T => {
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      response.cookies.set(cookie)
    })
    // Every non-passthrough branch (redirects, 401/403 JSON) must carry
    // the CSP too — it embeds this request's nonce.
    response.headers.set('Content-Security-Policy', cspHeaderValue)
    return response
  }

  // CSRF protection for state-changing dashboard API routes.
  // Applies to POST/PUT/PATCH/DELETE on /api/* except /api/v1/* (stateless API-key auth)
  // and webhook endpoints (HMAC-signed, not cookie-session based).
  if (
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) &&
    request.nextUrl.pathname.startsWith('/api/') &&
    !request.nextUrl.pathname.startsWith('/api/v1/') &&
    !request.nextUrl.pathname.includes('/webhook')
  ) {
    const headerToken = request.headers.get('x-csrf-token')
    const cookieToken = request.cookies.get('csrf_token')?.value
    if (!headerToken || !cookieToken || headerToken !== cookieToken) {
      return withRefreshedCookies(
        NextResponse.json({ error: 'Invalid or missing CSRF token' }, { status: 403 })
      )
    }
  }

  // Auth pages - redirect to dashboard if already logged in.
  // Exception: when an invite token is in the query string we
  // send the already-signed-in user to /join/<token> instead so
  // they can accept the invitation in one click. Without this,
  // a forwarded invite link to someone who's already signed in
  // would silently drop them on /dashboard.
  if (user && (
    request.nextUrl.pathname === '/login' ||
    request.nextUrl.pathname === '/signup' ||
    request.nextUrl.pathname === '/forgot-password'
  )) {
    const url = request.nextUrl.clone()
    const inviteToken = request.nextUrl.searchParams.get('invite')
    if (
      inviteToken &&
      (request.nextUrl.pathname === '/login' ||
        request.nextUrl.pathname === '/signup')
    ) {
      url.pathname = `/join/${encodeURIComponent(inviteToken)}`
      url.search = ''
    } else {
      url.pathname = '/overview'
      url.search = ''
    }
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // Protected pages - redirect to login if not authenticated. Kept in
  // sync with the institute-first IA (Phase 1): every dashboard-group
  // page is listed so unauthenticated visitors bounce to /login before
  // React mounts instead of flashing the client-side auth gate.
  // NOTE: /join/[token] is deliberately NOT listed — invite redemption
  // must stay reachable for signed-out invitees.
  const protectedPaths = [
    '/dashboard', // legacy CRM dashboard (compatibility route)
    '/overview',
    '/inbox',
    '/contacts',
    '/pipelines',
    '/broadcasts',
    '/automations',
    '/flows',
    '/settings',
    '/notifications',
    '/coaching-catalog',
    '/admissions',
    '/students',
    '/attendance',
    '/schedule',
    '/exams',
    '/follow-ups',
    '/follow-up-queue',
    '/automation-settings',
    '/agents',
    '/copilot',
  ]
  if (!user && protectedPaths.some(path => request.nextUrl.pathname.startsWith(path))) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // API routes that need auth (not webhooks)
  if (!user && request.nextUrl.pathname.startsWith('/api/whatsapp/') &&
      !request.nextUrl.pathname.includes('/webhook')) {
    return withRefreshedCookies(
      NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    )
  }

  supabaseResponse.headers.set('Content-Security-Policy', cspHeaderValue)
  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}