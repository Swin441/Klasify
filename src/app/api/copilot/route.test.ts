// ============================================================
// /api/copilot route — Phase 13 action-plan integration.
// ============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getCurrentAccount, toErrorResponse } = vi.hoisted(() => ({
  getCurrentAccount: vi.fn(),
  toErrorResponse: vi.fn(),
}));
const { runCopilot } = vi.hoisted(() => ({ runCopilot: vi.fn() }));
const { createActionPlan } = vi.hoisted(() => ({ createActionPlan: vi.fn() }));
const { checkRateLimit, rateLimitResponse } = vi.hoisted(() => ({
  checkRateLimit: vi.fn(),
  rateLimitResponse: vi.fn(),
}));
const { loadAiConfig } = vi.hoisted(() => ({ loadAiConfig: vi.fn() }));

vi.mock('@/lib/auth/account', () => ({ getCurrentAccount, toErrorResponse }));
vi.mock('@/lib/copilot/service', () => ({ runCopilot }));
vi.mock('@/lib/ai-actions/service', () => ({
  createActionPlan,
  AiActionValidationError: class extends Error {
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
  RATE_LIMITS: { copilot: { limit: 20, windowMs: 60_000 } },
}));
vi.mock('@/lib/ai/config', () => ({ loadAiConfig }));

import { GET, POST } from './route';

const ACC = '11111111-1111-4111-8111-000000000001';
const USER_ID = '22222222-2222-4222-8222-000000000001';

function buildCtx() {
  return {
    supabase: {} as never,
    accountId: ACC,
    userId: USER_ID,
    role: 'agent' as const,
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
  vi.mocked(getCurrentAccount).mockReset();
  vi.mocked(runCopilot).mockReset();
  vi.mocked(createActionPlan).mockReset();
  vi.mocked(checkRateLimit).mockReset();
  vi.mocked(rateLimitResponse).mockReset();
  vi.mocked(loadAiConfig).mockReset();
  vi.mocked(toErrorResponse).mockReset();

  vi.mocked(getCurrentAccount).mockResolvedValue(buildCtx());
  vi.mocked(checkRateLimit).mockReturnValue({
    success: true,
    remaining: 20,
    reset: Date.now() + 60_000,
    limit: 20,
  });
  vi.mocked(rateLimitResponse).mockReturnValue(
    jsonResponse({ error: 'rate limited' }, 429) as never,
  );
  vi.mocked(toErrorResponse).mockImplementation((err: unknown) => {
    const e = err as { status?: number; code?: string } | null;
    const status = e?.status ?? 500;
    return jsonResponse(
      { error: (err as Error)?.message ?? 'error' },
      status,
    ) as never;
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /api/copilot', () => {
  it('reports configured=false when no AI key is set', async () => {
    vi.mocked(loadAiConfig).mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { configured: boolean };
    expect(body.configured).toBe(false);
  });

  it('reports configured=true when a key is set', async () => {
    vi.mocked(loadAiConfig).mockResolvedValue({
      provider: 'openai',
      apiKey: 'sk-test',
    });
    const res = await GET();
    const body = (await res.json()) as { configured: boolean };
    expect(body.configured).toBe(true);
  });
});

describe('POST /api/copilot', () => {
  it('routes informational questions to the LLM service', async () => {
    vi.mocked(runCopilot).mockResolvedValue({
      summary: 'ok',
      answer: 'all good',
      insights: [],
      actions: [],
      domains: ['students'],
    });
    const req = new Request('http://localhost/api/copilot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Which batch has the lowest attendance?',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(runCopilot).toHaveBeenCalledTimes(1);
    expect(createActionPlan).not.toHaveBeenCalled();
  });

  it('routes actionable requests to createActionPlan', async () => {
    vi.mocked(createActionPlan).mockResolvedValue({
      plan: {
        id: 'plan-1',
        status: 'pending',
        requestText: 'Send a WhatsApp reminder to students below 70%',
        payload: {
          actions: [
            {
              type: 'send_whatsapp_template',
              reason: 'Send WhatsApp reminder: attendance below 70%',
              targets: [
                {
                  admissionId: 'a-1',
                  studentName: 'Anu',
                  batchName: 'A',
                  metric: '60%',
                },
              ],
              proposedDueAt: null,
              templateId: 't-1',
              templateName: 'fee_reminder',
              templateLanguage: 'en_US',
              templateCandidates: [],
            },
          ],
        },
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
    const req = new Request('http://localhost/api/copilot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Send a WhatsApp reminder to students below 70%',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      kind: string;
      actionPlan: { planId: string; targetCount: number };
    };
    expect(body.kind).toBe('action_plan');
    expect(body.actionPlan.planId).toBe('plan-1');
    expect(body.actionPlan.targetCount).toBe(1);
    expect(createActionPlan).toHaveBeenCalledTimes(1);
    expect(runCopilot).not.toHaveBeenCalled();
  });

  it('returns 400 when the action plan cannot be drafted', async () => {
    const { AiActionValidationError } = await import(
      '@/lib/ai-actions/service'
    );
    vi.mocked(createActionPlan).mockRejectedValue(
      new AiActionValidationError('No students match'),
    );
    const req = new Request('http://localhost/api/copilot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Send a WhatsApp reminder to students below 70%',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });
});