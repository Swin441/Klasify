// ============================================================
// /api/ai-actions/plans/[id]/approve route test (Phase 13).
//
// Confirms:
//   - the route requires the 'agent' role
//   - foreign plan ids return 404 via AiActionNotFoundError
//   - approved body shape is forwarded to the service
// ============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { requireRole, toErrorResponse } = vi.hoisted(() => ({
  requireRole: vi.fn(),
  toErrorResponse: vi.fn(),
}));
const { approveAndExecuteActionPlan } = vi.hoisted(() => ({
  approveAndExecuteActionPlan: vi.fn(),
}));

vi.mock('@/lib/auth/account', () => ({ requireRole, toErrorResponse }));
vi.mock('@/lib/ai-actions/service', () => ({
  approveAndExecuteActionPlan,
  AiActionValidationError: class extends Error {
    status = 400;
    constructor(message: string) {
      super(message);
      this.name = 'AiActionValidationError';
    }
  },
  AiActionNotFoundError: class extends Error {
    status = 404;
    constructor(message: string) {
      super(message);
      this.name = 'AiActionNotFoundError';
    }
  },
  AiActionConflictError: class extends Error {
    status = 409;
    constructor(message: string) {
      super(message);
      this.name = 'AiActionConflictError';
    }
  },
  AiActionExpiredError: class extends Error {
    status = 410;
    constructor(message: string) {
      super(message);
      this.name = 'AiActionExpiredError';
    }
  },
}));

import { POST } from './route';

const ACC = '11111111-1111-4111-8111-000000000001';
const USER_ID = '22222222-2222-4222-8222-000000000001';
const PLAN_ID = '33333333-3333-4333-8333-000000000001';

function buildCtx(role: 'agent' | 'viewer' = 'agent') {
  return {
    supabase: {} as never,
    accountId: ACC,
    userId: USER_ID,
    role,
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
  vi.mocked(approveAndExecuteActionPlan).mockReset();
  vi.mocked(toErrorResponse).mockReset();
  vi.mocked(requireRole).mockImplementation(async (role: 'agent') => {
    if (role !== 'agent') {
      // Match the real ForbiddenError shape so the toErrorResponse
      // mock can map it to 403.
      const err = new Error('forbidden') as Error & { status: number };
      err.status = 403;
      throw err;
    }
    return buildCtx('agent');
  });
  vi.mocked(toErrorResponse).mockImplementation((err: unknown) => {
    const e = err as { status?: number; name?: string } | null;
    let status = e?.status ?? 500;
    if (e?.name === 'ForbiddenError') status = 403;
    if (e?.name === 'UnauthorizedError') status = 401;
    return jsonResponse(
      { error: (err as Error)?.message ?? 'error' },
      status,
    ) as never;
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('POST /api/ai-actions/plans/[id]/approve', () => {
  it('refuses callers below the agent role', async () => {
    // The route calls requireRole('agent'); our mock mirrors the
    // real ForbiddenError shape (status: 403) and toErrorResponse
    // maps that to 403.
    vi.mocked(requireRole).mockImplementationOnce(async () => {
      const err = new Error('forbidden') as Error & { status: number };
      err.status = 403;
      throw err;
    });
    const req = new Request(
      `http://localhost/api/ai-actions/plans/${PLAN_ID}/approve`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    const res = await POST(req, {
      params: Promise.resolve({ id: PLAN_ID }),
    });
    expect(res.status).toBe(403);
  });

  it('returns 404 for an unknown plan id', async () => {
    const { AiActionNotFoundError } = await import(
      '@/lib/ai-actions/service'
    );
    vi.mocked(approveAndExecuteActionPlan).mockRejectedValue(
      new AiActionNotFoundError('Action plan not found'),
    );
    const req = new Request(
      `http://localhost/api/ai-actions/plans/${PLAN_ID}/approve`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    const res = await POST(req, {
      params: Promise.resolve({ id: PLAN_ID }),
    });
    expect(res.status).toBe(404);
  });

  it('forwards templateId and returns the reloaded plan', async () => {
    vi.mocked(approveAndExecuteActionPlan).mockResolvedValue({
      plan: {
        id: PLAN_ID,
        status: 'completed',
        requestText: 'send a reminder',
        payload: { actions: [] },
        result: null,
        errorMessage: null,
        createdAt: new Date().toISOString(),
        approvedAt: new Date().toISOString(),
        executedAt: new Date().toISOString(),
        cancelledAt: null,
        expiresAt: new Date().toISOString(),
        isExpired: false,
      },
    });
    const req = new Request(
      `http://localhost/api/ai-actions/plans/${PLAN_ID}/approve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateId: 'tpl-1' }),
      },
    );
    const res = await POST(req, {
      params: Promise.resolve({ id: PLAN_ID }),
    });
    expect(res.status).toBe(200);
    expect(approveAndExecuteActionPlan).toHaveBeenCalledWith(
      expect.anything(),
      ACC,
      USER_ID,
      PLAN_ID,
      { templateId: 'tpl-1' },
    );
  });
});
