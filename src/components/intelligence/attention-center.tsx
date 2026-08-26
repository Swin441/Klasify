'use client'

// ============================================================
// Attention Center — Phase 11.
//
// The prioritised operational problem list. Every issue arrives from
// the deterministic rules in src/lib/intelligence/service.ts already
// severity-sorted; this component only renders urgency (coloured dot
// + count chip), a concise explanation, and a deep link into the
// EXISTING workflow that resolves the problem. It never re-implements
// those workflows.
// ============================================================

import Link from 'next/link'
import { ChevronRight, ShieldCheck, TriangleAlert } from 'lucide-react'

import type { AttentionIssue, AttentionSeverity } from '@/lib/intelligence/types'
import { cn } from '@/lib/utils'
import { SectionPanel } from './kpi-card'

const SEVERITY_DOT: Record<AttentionSeverity, string> = {
  high: 'bg-red-500',
  medium: 'bg-amber-500',
  low: 'bg-sky-500',
}

const SEVERITY_LABEL: Record<AttentionSeverity, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
}

const SEVERITY_CHIP: Record<AttentionSeverity, string> = {
  high: 'border-red-500/30 bg-red-500/10 text-red-400',
  medium: 'border-amber-500/30 bg-amber-500/10 text-amber-400',
  low: 'border-sky-500/30 bg-sky-500/10 text-sky-400',
}

export function AttentionCenter({
  issues,
}: {
  issues: readonly AttentionIssue[]
}) {
  return (
    <SectionPanel
      title="Attention Center"
      description="Deterministic checks across attendance, fees and follow-ups — most urgent first."
    >
      {issues.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
          <div className="flex size-10 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-500">
            <ShieldCheck className="size-5" />
          </div>
          <p className="text-sm font-medium text-foreground">Nothing needs attention</p>
          <p className="max-w-sm text-xs text-muted-foreground">
            Attendance, fees and follow-ups all look healthy for the selected period.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-border">
          {issues.map((issue) => (
            <li key={issue.key}>
              <Link
                href={issue.href}
                className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-accent/40 sm:px-5"
              >
                <span
                  className={cn('size-2 shrink-0 rounded-full', SEVERITY_DOT[issue.severity])}
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-sm font-semibold text-foreground">{issue.title}</span>
                    <span
                      className={cn(
                        'inline-flex items-center rounded-full border px-1.5 py-px text-[10px] font-semibold uppercase tracking-wider',
                        SEVERITY_CHIP[issue.severity],
                      )}
                    >
                      {SEVERITY_LABEL[issue.severity]}
                      {issue.count > 1 ? ` · ${issue.count}` : ''}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground" title={issue.description}>
                    {issue.description}
                  </p>
                </div>
                <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
                  Act
                  <ChevronRight className="size-3.5" aria-hidden />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </SectionPanel>
  )
}

/** Skeleton while the snapshot loads. */
export function AttentionCenterSkeleton() {
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      <header className="flex items-center gap-2 border-b border-border px-4 py-3 sm:px-5">
        <TriangleAlert className="size-4 text-muted-foreground" />
        <div className="h-3 w-32 animate-pulse rounded-md bg-muted" />
      </header>
      <div className="divide-y divide-border">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center gap-3 px-4 py-3.5 sm:px-5">
            <div className="size-2 animate-pulse rounded-full bg-muted" />
            <div className="flex-1 space-y-1.5">
              <div className="h-3 w-40 animate-pulse rounded-md bg-muted" />
              <div className="h-2.5 w-64 max-w-full animate-pulse rounded-md bg-muted" />
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
