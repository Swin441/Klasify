// Shared helper for interpreting Supabase auth errors that involve
// email sending. Supabase's built-in email service enforces an hourly
// send quota; when it is exhausted, signUp()/resetPasswordForEmail()
// fail with `over_email_send_rate_limit` (HTTP 429, message
// "Email rate limit exceeded"). The UI must tell the user that email
// delivery is temporarily unavailable — not show a generic error.

export type AuthErrorLike = {
  message?: string | null;
  code?: string | null;
  status?: number | null;
};

export const EMAIL_RATE_LIMIT_MESSAGE =
  "Email sending is temporarily rate-limited. Please wait a few minutes and try again.";

/**
 * Detects Supabase email-send rate limiting from an auth error.
 * Accepts an AuthError-like object (message/code/status) or a plain
 * message string so it works regardless of the supabase-js version.
 */
export function isEmailRateLimitError(
  error: AuthErrorLike | string | null | undefined
): boolean {
  if (!error) return false;

  const message = typeof error === "string" ? error : (error.message ?? "");
  const code = typeof error === "string" ? "" : (error.code ?? "");
  const status = typeof error === "string" ? 0 : (error.status ?? 0);

  const haystack = `${code} ${message}`.toLowerCase();

  if (status === 429 && haystack.includes("email")) return true;

  return (
    haystack.includes("over_email_send_rate_limit") ||
    haystack.includes("email rate limit exceeded") ||
    haystack.includes("rate limit")
  );
}