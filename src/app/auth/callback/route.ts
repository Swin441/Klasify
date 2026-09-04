import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";

export const dynamic = "force-dynamic";

// Supabase auth email links (signup confirmation + password recovery)
// land here in one of two shapes:
//
//   /auth/callback?code=<pkce-code>&next=/destination
//     Success path — exchange the one-time PKCE code for a session
//     server-side and persist it as httpOnly cookies, then redirect.
//
//   /auth/callback?error=access_denied&error_code=otp_expired&next=...
//     The link was expired, already consumed (e.g. pre-fetched by an
//     email security scanner), or otherwise rejected before an
//     exchange could happen. The user is sent to a friendly
//     /auth-error page instead of a raw 404/JSON error.
//
// Codes, tokens and error payloads are deliberately never logged.

function safeDestination(next: string | null): string {
  // Only same-origin relative paths are allowed (open-redirect guard).
  if (
    next &&
    next.startsWith("/") &&
    !next.startsWith("//") &&
    !next.includes("://")
  ) {
    return next;
  }
  return "/dashboard";
}

export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const code = searchParams.get("code");
  const errorParam = searchParams.get("error");
  const errorCode = searchParams.get("error_code");
  const next = safeDestination(searchParams.get("next"));

  // Supabase redirected here with an error — the link was expired,
  // already used, or malformed. No session can be established.
  if (errorParam) {
    const reason = errorCode === "otp_expired" ? "expired" : "invalid";
    return NextResponse.redirect(
      new URL(`/auth-error?reason=${reason}`, origin)
    );
  }

  if (code) {
    const cookieStore = await cookies();

    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return cookieStore.getAll();
          },
          setAll(cookiesToSet) {
            try {
              cookiesToSet.forEach(({ name, value, options }) =>
                cookieStore.set(name, value, options)
              );
            } catch {
              // `set()` throws when called during a Server Component
              // render; inside a Route Handler it is always allowed,
              // so this branch is effectively unreachable here.
            }
          },
        },
      }
    );

    // Exchange the one-time PKCE code for a session. Writes the
    // session cookies via setAll() above before we redirect.
    const { error: exchangeError } =
      await supabase.auth.exchangeCodeForSession(code);

    if (!exchangeError) {
      return NextResponse.redirect(new URL(next, origin));
    }

    // A failed exchange almost always means the code was already
    // consumed (email scanners pre-fetch links) or has expired.
    return NextResponse.redirect(
      new URL("/auth-error?reason=expired", origin)
    );
  }

  // Neither a code nor an error parameter — treat as an invalid link.
  return NextResponse.redirect(new URL("/auth-error?reason=invalid", origin));
}