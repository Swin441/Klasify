'use client';

// ============================================================
// ActionPlanCard — preview + approval UI for AI action plans
// (Phase 13). All animation is plain CSS (no motion lib needed
// for a small card). The component is the ONLY entry point that
// shows plan-side effects: it never sends a message or creates
// a follow-up on its own — every side-effect goes through the
// /api/ai-actions/plans/[id]/approve route.
// ============================================================

import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { AiActionPlanRecord } from '@/lib/ai-actions/types';

interface ActionPlanCardProps {
  plan: AiActionPlanRecord;
  /** True when the signed-in user is allowed to approve. */
  canApprove: boolean;
  onApprove?: (planId: string) => Promise<void> | void;
  onCancel?: (planId: string) => Promise<void> | void;
  /** When set, called every 60s so the expiry chip updates. */
  onRefresh?: (planId: string) => Promise<void> | void;
}

const STATUS_LABEL: Record<AiActionPlanRecord['status'], string> = {
  pending: 'Awaiting your approval',
  approved: 'Approved — preparing',
  executing: 'Running',
  completed: 'Completed',
  partially_completed: 'Partially completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  expired: 'Expired',
};

interface StatusTone {
  Icon: typeof Clock;
  classes: string;
  description: string;
}

const STATUS_TONE: Record<AiActionPlanRecord['status'], StatusTone> = {
  pending: {
    Icon: Clock,
    classes: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
    description:
      'Nothing has been sent yet — review the audience and approve to send.',
  },
  approved: {
    Icon: Loader2,
    classes: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
    description: 'Approved by your team — running against the latest data.',
  },
  executing: {
    Icon: Loader2,
    classes: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
    description: 'Sending messages and creating follow-ups.',
  },
  completed: {
    Icon: CheckCircle2,
    classes: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
    description: 'All actions completed successfully.',
  },
  partially_completed: {
    Icon: AlertTriangle,
    classes: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
    description:
      'Some actions completed. Review the result below for the failures.',
  },
  failed: {
    Icon: XCircle,
    classes: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
    description: 'No actions completed successfully.',
  },
  cancelled: {
    Icon: X,
    classes: 'border-slate-500/30 bg-slate-500/10 text-slate-300',
    description: 'You cancelled this plan — nothing was sent.',
  },
  expired: {
    Icon: Clock,
    classes: 'border-slate-500/30 bg-slate-500/10 text-slate-400',
    description: 'This plan expired before approval and cannot be executed.',
  },
};

function formatRemaining(expiresAt: string): string {
  const expires = new Date(expiresAt).getTime();
  const now = Date.now();
  const minutes = Math.max(0, Math.round((expires - now) / 60_000));
  if (minutes < 60) return `${minutes}m remaining`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h remaining`;
  const days = Math.round(hours / 24);
  return `${days}d remaining`;
}

function actionLabel(type: string): string {
  if (type === 'create_follow_up') return 'Create follow-ups';
  if (type === 'send_whatsapp_template') return 'Send WhatsApp';
  return type;
}

function actionIconType(type: string) {
  if (type === 'create_follow_up') return Sparkles;
  if (type === 'send_whatsapp_template') return Send;
  return MessageSquare;
}

export function ActionPlanCard({
  plan,
  canApprove,
  onApprove,
  onCancel,
  onRefresh,
}: ActionPlanCardProps) {
  const tone = STATUS_TONE[plan.status];
  const Icon = tone.Icon;
  const [busy, setBusy] = useState<null | 'approve' | 'cancel'>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!onRefresh) return;
    if (plan.status !== 'pending') return;
    const t = setInterval(() => {
      void onRefresh(plan.id);
    }, 60_000);
    return () => clearInterval(t);
  }, [onRefresh, plan.id, plan.status]);

  const totalTargets = plan.payload.actions.reduce(
    (sum, a) => sum + a.targets.length,
    0,
  );

  async function handleApprove() {
    if (!onApprove) return;
    setBusy('approve');
    setError(null);
    try {
      await onApprove(plan.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to approve');
    } finally {
      setBusy(null);
    }
  }

  async function handleCancel() {
    if (!onCancel) return;
    setBusy('cancel');
    setError(null);
    try {
      await onCancel(plan.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel');
    } finally {
      setBusy(null);
    }
  }

  const isPending = plan.status === 'pending' && !plan.isExpired;
  const isExecuting =
    plan.status === 'approved' || plan.status === 'executing';
  const showActions = isPending || isExecuting;

  return (
    <div
      className="ai-action-card overflow-hidden rounded-xl border border-border bg-card"
      data-status={plan.status}
    >
      <div className="flex items-start gap-3 border-b border-border px-4 py-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Sparkles className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-foreground">Proposed action</p>
          <p className="truncate text-xs text-muted-foreground">
            “{plan.requestText}”
          </p>
        </div>
        <Badge
          variant="outline"
          className={cn('ai-action-status border', tone.classes)}
        >
          <Icon
            className={cn(
              'mr-1 h-3 w-3',
              plan.status === 'executing' || plan.status === 'approved'
                ? 'animate-spin'
                : '',
            )}
          />
          {STATUS_LABEL[plan.status]}
        </Badge>
      </div>

      <div className="grid gap-3 px-4 py-3 sm:grid-cols-3">
        <div>
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
            Audience
          </p>
          <CountUp value={totalTargets} />
        </div>
        <div>
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
            Why
          </p>
          <ul className="mt-1 space-y-0.5 text-xs text-foreground">
            {plan.payload.actions.map((a) => {
              const AIcon = actionIconType(a.type);
              return (
                <li key={a.type} className="flex items-center gap-1.5">
                  <AIcon className="h-3 w-3 text-primary" />
                  <span>{actionLabel(a.type)}</span>
                </li>
              );
            })}
          </ul>
        </div>
        <div>
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
            Expiration
          </p>
          <p className="mt-1 text-xs text-foreground">
            {isPending ? formatRemaining(plan.expiresAt) : 'Locked'}
          </p>
        </div>
      </div>

      <p className="px-4 pb-3 text-xs text-muted-foreground">
        {tone.description}
      </p>

      {totalTargets > 0 && (
        <div className="border-t border-border px-4 py-2">
          <details className="group">
            <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
              View the {totalTargets} student
              {totalTargets === 1 ? '' : 's'} in this plan
            </summary>
            <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto pr-1 text-xs">
              {plan.payload.actions.flatMap((a) =>
                a.targets.map((t) => (
                  <li
                    key={`${a.type}:${t.admissionId}`}
                    className="flex items-center justify-between gap-2 rounded-md bg-muted/30 px-2 py-1.5"
                  >
                    <span className="truncate text-foreground">
                      {t.studentName ?? 'Unnamed student'}
                      {t.batchName ? (
                        <span className="text-muted-foreground">
                          {' · '}
                          {t.batchName}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {t.metric}
                    </span>
                  </li>
                )),
              )}
            </ul>
          </details>
        </div>
      )}

      {plan.result && plan.result.items.length > 0 && (
        <div className="border-t border-border px-4 py-3 text-xs">
          <p className="mb-1 font-medium text-foreground">Result</p>
          <p className="text-muted-foreground">
            {plan.result.succeeded} succeeded · {plan.result.failed} failed
          </p>
          {plan.result.failed > 0 && (
            <ul className="mt-1 space-y-0.5 text-muted-foreground">
              {plan.result.items
                .filter((i) => !i.ok)
                .slice(0, 3)
                .map((i) => (
                  <li key={i.admissionId} className="truncate">
                    {i.studentName ?? 'Student'} — {i.errorMessage ?? 'failed'}
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}

      {showActions && (
        <div className="flex items-center justify-end gap-2 border-t border-border bg-muted/20 px-4 py-2.5">
          {onCancel && isPending && (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleCancel}
              disabled={busy !== null}
            >
              <X className="mr-1 h-3 w-3" /> Cancel
            </Button>
          )}
          {onApprove && isPending && canApprove && (
            <Button size="sm" onClick={handleApprove} disabled={busy !== null}>
              {busy === 'approve' ? (
                <Loader2 className="mr-1 h-3 w-3 animate-spin" />
              ) : (
                <Check className="mr-1 h-3 w-3" />
              )}
              Approve &amp; send
            </Button>
          )}
        </div>
      )}

      {error && (
        <p className="border-t border-rose-500/30 bg-rose-500/5 px-4 py-2 text-xs text-rose-300">
          {error}
        </p>
      )}
    </div>
  );
}

function CountUp({ value }: { value: number }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    let raf = 0;
    const start = performance.now();
    const duration = 480;
    const from = 0;
    const to = value;
    function step(now: number) {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setShown(Math.round(from + (to - from) * eased));
      if (t < 1) raf = requestAnimationFrame(step);
    }
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return (
    <p className="ai-action-count mt-0.5 text-2xl font-semibold tabular-nums text-foreground">
      {shown}
    </p>
  );
}