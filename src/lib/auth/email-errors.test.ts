import { describe, expect, it } from "vitest";

import { EMAIL_RATE_LIMIT_MESSAGE, isEmailRateLimitError } from "./email-errors";

describe("isEmailRateLimitError", () => {
  it("detects over_email_send_rate_limit by error code", () => {
    expect(
      isEmailRateLimitError({ code: "over_email_send_rate_limit" })
    ).toBe(true);
  });

  it("detects the GoTrue message form", () => {
    expect(isEmailRateLimitError("429: email rate limit exceeded")).toBe(true);
    expect(
      isEmailRateLimitError({ message: "Email rate limit exceeded" })
    ).toBe(true);
  });

  it("detects a 429 status carrying an email-related message", () => {
    expect(
      isEmailRateLimitError({ status: 429, message: "email request throttled" })
    ).toBe(true);
  });

  it("does not flag ordinary auth errors", () => {
    expect(
      isEmailRateLimitError({ message: "Invalid login credentials" })
    ).toBe(false);
    expect(
      isEmailRateLimitError({ status: 400, message: "User already registered" })
    ).toBe(false);
    expect(isEmailRateLimitError(null)).toBe(false);
    expect(isEmailRateLimitError(undefined)).toBe(false);
    expect(isEmailRateLimitError("")).toBe(false);
  });

  it("exposes a user-friendly rate-limit message", () => {
    expect(EMAIL_RATE_LIMIT_MESSAGE).toMatch(/rate-limited/i);
    expect(EMAIL_RATE_LIMIT_MESSAGE).toMatch(/try again/i);
  });
});