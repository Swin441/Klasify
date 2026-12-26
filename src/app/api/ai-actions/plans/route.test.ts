// ============================================================
// /api/ai-actions/plans route tests (Phase 13).
//
// Boundary strategy:
//   * @/lib/auth/account -> vi.mock with role-aware context
//   * @/lib/ai-actions/service -> vi.mock so the route tests stay
//     about HTTP semantics (auth, role, validation, status codes).
// ============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { requireRole, getCurrentAccount, toErrorResponse } = vi.hoisted(
  () => ({
    requireRole: vi.fn(),
    getCurrentAccount: vi.fn(),
    toErrorResponse: vi.fn(),
  }),
);
const { createActionPlan, listActionPlans } = vi.hoisted(() => ({
  createActionPlan: vi.fn(),
  listActionPlans: vi.fn(),
}));
const { checkRateLimit, rateLimitResponse, __resetRateLimitForTests } =
  vi.hoisted(() => ({
    checkRateLimit: vi.fn(),
    rateLimitResponse: vi.fn(),
    __resetRateLimitForTests: vi.fn(),
  }));

vi.mock('@/lib/auth/account', () => ({
  requireRole,
  getCurrentAccount,
  toErrorResponse,
}));
vi.mock('@/lib/ai-actions/service', () => ({
  createActionPlan,
  listActionPlans,
  AiActionValidationError: class extends Error {
    code = 'invalid_input';
    status = 400;
    constructor(message: string) {
      super(message);
      this.name = 'AiActionValidationError';
    }
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS: { aiDraft: { limit: 60, windowMs: 60_000 } },
  __resetRateLimitForTests,
}));

import { GET, POST } from './route';

const ACC = '11111111-1111-4111-8111-000000000001';
const USER_ID = '22222222-2222-4222-8222-000000000001';

function buildCtx(overrides: Partial<{ role: 'agent' | 'viewer' }> = {}) {
  return {
    supabase: {} as never,
    accountId: ACC,
    userId: USER_ID,
    role: overrides.role ?? 'agent',
    account: { id: ACC, name: 'Acme' },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  vi.mocked(requireRole).mockReset();
  vi.mocked(getCurrentAccount).mockReset();
  vi.mocked(createActionPlan).mockReset();
  vi.mocked(listActionPlans).mockReset();
  vi.mocked(checkRateLimit).mockReset();
  vi.mocked(rateLimitResponse).mockReset();
  vi.mocked(toErrorResponse).mockReset();

  vi.mocked(getCurrentAccount).mockResolvedValue(buildCtx());
  vi.mocked(requireRole).mockImplementation(async (role: 'agent') => {
    return buildCtx({ role });
  });
  vi.mocked(checkRateLimit).mockReturnValue({
    success: true,
    remaining: 60,
    reset: Date.now() + 60_000,
    limit: 60,
  });
  vi.mocked(rateLimitResponse).mockReturnValue(
    jsonResponse({ error: 'rate limited' }, 429) as never,
  );
  vi.mocked(toErrorResponse).mockImplementation((err: unknown) => {
    const status =
      (err as { status?: number } | null)?.status ??
      ((err as { code?: string } | null)?.code === 'invalid_input' ? 400 : 500);
    return jsonResponse(
      { error: (err as Error)?.message ?? 'error' },
      status,
    ) as never;
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /api/ai-actions/plans', () => {
  it('returns the account-scoped list', async () => {
    vi.mocked(listActionPlans).mockResolvedValue([]);
    const req = new Request('http://localhost/api/ai-actions/plans');
    const res = await GET(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { plans: unknown };
    expect(body.plans).toEqual([]);
    expect(listActionPlans).toHaveBeenCalledTimes(1);
  });

  it('maps auth errors to toErrorResponse', async () => {
    vi.mocked(getCurrentAccount).mockRejectedValue(
      Object.assign(new Error('no auth'), { status: 401 }),
    );
    const req = new Request('http://localhost/api/ai-actions/plans');
    const res = await GET(req);
    expect(res.status).toBe(401);
  });
});

describe('POST /api/ai-actions/plans', () => {
  it('validates the body and rate-limits per user', async () => {
    vi.mocked(createActionPlan).mockResolvedValue({
      plan: {
        id: 'p-1',
        status: 'pending',
        requestText: 'send a reminder',
        payload: { actions: [] },
        result: null,
        errorMessage: null,
        createdAt: new Date().toISOString(),
        approvedAt: null,
        executedAt: null,
        cancelledAt: null,
        expiresAt: new Date().toISOString(),
        isExpired: false,
      },
    });
    const req = new Request('http://localhost/api/ai-actions/plans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'send a reminder' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(checkRateLimit).toHaveBeenCalledWith(
      expect.stringContaining('ai-actions:'),
      expect.anything(),
    );
    expect(createActionPlan).toHaveBeenCalledTimes(1);
  });

  it('returns 429 when the user is rate-limited', async () => {
    vi.mocked(checkRateLimit).mockReturnValue({
      success: false,
      remaining: 0,
      reset: Date.now() + 60_000,
      limit: 60,
    });
    const req = new Request('http://localhost/api/ai-actions/plans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'send a reminder' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(429);
  });

  it('maps AiActionValidationError to 400', async () => {
    const { AiActionValidationError } = await import(
      '@/lib/ai-actions/service'
    );
    vi.mocked(createActionPlan).mockRejectedValue(
      new AiActionValidationError('No students match'),
    );
    const req = new Request('http://localhost/api/ai-actions/plans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'send a reminder' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });
});