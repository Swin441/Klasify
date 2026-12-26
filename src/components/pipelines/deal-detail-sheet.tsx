"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { formatCurrency } from "@/lib/currency";
import { FOLLOW_UP_TYPE_LABELS } from "@/lib/follow-ups/validation";
import type { Deal, FollowUp, PipelineStage } from "@/types";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import {
  CalendarClock,
  Check,
  GraduationCap,
  Pencil,
  X,
} from "lucide-react";

interface DealDetailSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The deal to show. Null renders nothing meaningful; the sheet stays empty. */
  deal: Deal | null;
  /** Board stages, used to resolve the deal's stage name (deals don't embed it). */
  stages: PipelineStage[];
  /** Opens the existing edit form for this deal. */
  onEdit: (deal: Deal) => void;
}

function formatDate(dateStr?: string | null) {
  if (!dateStr) return null;
  return new Date(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function statusChipClass(status?: string | null) {
  if (status === "won" || status === "completed" || status === "paid") {
    return "bg-primary/15 text-primary";
  }
  if (status === "lost" || status === "cancelled") {
    return "bg-red-500/15 text-red-400";
  }
  if (status === "partial") return "bg-amber-500/10 text-amber-300";
  return "bg-muted text-muted-foreground";
}

// One read-only row in the details grid. Renders nothing when the
// value is absent so the sheet only shows what the counsellor filled in.
function DetailRow({ label, value }: { label: string; value?: string | null }) {
  if (value == null || value === "") return null;
  return (
    <div className="grid gap-0.5">
      <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </span>
      <span className="break-words text-sm text-foreground">{value}</span>
    </div>
  );
}

export function DealDetailSheet({
  open,
  onOpenChange,
  deal,
  stages,
  onEdit,
}: DealDetailSheetProps) {
  const supabase = createClient();

  const [followUps, setFollowUps] = useState<FollowUp[]>([]);
  const [loadingFollowUps, setLoadingFollowUps] = useState(false);
  const [admission, setAdmission] = useState<{
    id: string;
    status: string;
    payment_status: string;
  } | null>(null);

  const stageName =
    stages.find((s) => s.id === deal?.stage_id)?.name ?? null;

  // Load the deal's related data once the sheet opens for a deal:
  //   - follow-ups through the account-scoped API (the server derives
  //     the account from the authenticated session, never the client),
  //   - the converted admission (if any) straight through the
  //     RLS-scoped Supabase client, so the convert CTA can hide.
  useEffect(() => {
    if (!open || !deal) {
      setFollowUps([]);
      setAdmission(null);
      return;
    }
    let cancelled = false;

    (async () => {
      setLoadingFollowUps(true);
      try {
        const resp = await fetch(
          `/api/follow-ups?deal_id=${encodeURIComponent(deal.id)}`,
        );
        const body = await resp.json().catch(() => null);
        if (!resp.ok) throw new Error(body?.error ?? "Failed to load");
        if (!cancelled) setFollowUps((body?.followUps ?? []) as FollowUp[]);
      } catch {
        // Non-fatal: the rest of the sheet still renders.
        if (!cancelled) setFollowUps([]);
      } finally {
        if (!cancelled) setLoadingFollowUps(false);
      }

      const { data } = await supabase
        .from("admissions")
        .select("id, status, payment_status")
        .eq("deal_id", deal.id)
        .maybeSingle();
      if (!cancelled) setAdmission(data ?? null);
    })();

    return () => {
      cancelled = true;
    };
  }, [open, deal, supabase]);

  if (!deal) return null;

  const qualificationRows: Array<{ label: string; value?: string | null }> = [
    { label: "Qualifying exam (optional)", value: deal.exam?.name ?? null },
    { label: "Course", value: deal.course?.name ?? null },
    { label: "Batch", value: deal.batch?.name ?? null },
    { label: "Lead source", value: deal.lead_source ?? null },
    { label: "Education", value: deal.education ?? null },
    {
      label: "Graduation year",
      value: deal.graduation_year == null ? null : String(deal.graduation_year),
    },
    { label: "Location", value: deal.location ?? null },
    { label: "Preparation level", value: deal.preparation_level ?? null },
    {
      label: "Budget",
      value:
        deal.budget == null || Number(deal.budget) === 0
          ? null
          : formatCurrency(Number(deal.budget), deal.currency),
    },
    { label: "Preferred mode", value: deal.preferred_mode ?? null },
    {
      label: "Parent involvement",
      value: deal.parent_involvement ? "Yes" : null,
    },
  ];
  const hasQualification = qualificationRows.some((r) => r.value);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="bg-popover border-border text-popover-foreground sm:max-w-lg w-full p-0"
      >
        <div className="flex h-full flex-col">
          <SheetHeader className="border-b border-border/50 p-4">
            <div className="flex items-start justify-between gap-2 pr-6">
              <SheetTitle className="break-words text-popover-foreground">
                {deal.title}
              </SheetTitle>
              {deal.status && deal.status !== "open" && (
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${statusChipClass(deal.status)}`}
                >
                  {deal.status === "won" ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <X className="h-3 w-3" />
                  )}
                  {deal.status === "won" ? "Won" : "Lost"}
                </span>
              )}
            </div>
            {admission && (
              <p className="mt-1 flex items-center gap-1 text-xs text-primary">
                <GraduationCap className="h-3.5 w-3.5" />
                Converted to admission ({admission.status})
              </p>
            )}
          </SheetHeader>

          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            {/* Core details */}
            <div className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border border-border bg-muted/50 p-3">
              <DetailRow
                label="Value"
                value={formatCurrency(deal.value, deal.currency)}
              />
              <DetailRow label="Stage" value={stageName} />
              <DetailRow
                label="Contact"
                value={deal.contact?.name || deal.contact?.phone || null}
              />
              <DetailRow
                label="Assignee"
                value={deal.assignee?.full_name ?? null}
              />
              <DetailRow
                label="Expected close"
                value={formatDate(deal.expected_close_date)}
              />
              <DetailRow label="Created" value={formatDate(deal.created_at)} />
            </div>

            {/* Lead qualification (migration 042 fields) */}
            {hasQualification && (
              <div className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border border-border bg-muted/50 p-3">
                {qualificationRows.map((row) => (
                  <DetailRow key={row.label} {...row} />
                ))}
              </div>
            )}

            {/* Notes */}
            {deal.notes && (
              <div className="rounded-lg border border-border bg-muted/50 p-3">
                <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Notes
                </span>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-foreground">
                  {deal.notes}
                </p>
              </div>
            )}

            {/* Related follow-ups */}
            <div className="rounded-lg border border-border bg-muted/50 p-3">
              <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Follow-ups
              </span>
              {loadingFollowUps ? (
                <p className="mt-2 text-sm text-muted-foreground">Loading…</p>
              ) : followUps.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">
                  No follow-ups scheduled yet.
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {followUps.map((fu) => (
                    <li
                      key={fu.id}
                      className="flex items-start justify-between gap-2 rounded-md border border-border/60 bg-card px-2.5 py-2"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">
                          {FOLLOW_UP_TYPE_LABELS[fu.type] ?? fu.type}: {fu.title}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {formatDate(fu.scheduled_at)}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${statusChipClass(fu.status)}`}
                      >
                        {fu.status}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Actions */}
          <div className="border-t border-border/50 bg-popover/80 p-4">
            {!admission && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mb-2 w-full border-primary/30 text-primary hover:bg-primary/10"
                render={
                  <Link href={`/admissions/new?deal_id=${deal.id}`} />
                }
              >
                <GraduationCap className="mr-2 h-4 w-4" />
                Convert to Admission
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mb-3 w-full border-primary/30 text-primary hover:bg-primary/10"
              render={<Link href={`/follow-ups/new?deal_id=${deal.id}`} />}
            >
              <CalendarClock className="mr-2 h-4 w-4" />
              Schedule follow-up
            </Button>
            <Button
              type="button"
              onClick={() => onEdit(deal)}
              className="w-full bg-primary text-primary-foreground hover:bg-primary/90"
            >
              <Pencil className="mr-2 h-4 w-4" />
              Edit deal
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}