'use client'

// ============================================================
// Intelligence KPI card — Phase 11.
//
// One premium tile per headline metric: icon chip, label, large
// tabular value and a contextual supporting row. The optional accent
// bar carries the operational TONE (healthy / watch / urgent) so an
// owner scanning the top row sees problems before labels.
//
// Purely presentational — all numbers arrive pre-computed from
// GET /api/intelligence/overview.
// ============================================================

import Link from 'next/link'
import type { ComponentType } from 'react'
import { cn } from '@/lib/utils'

export type KpiTone = 'neutral' | 'good' | 'warn' | 'bad'

const TONE_BAR: Record<KpiTone, string> = {
  neutral: 'bg-border',
  good: 'bg-emerald-500',
  warn: 'bg-amber-500',
  bad: 'bg-red-500',
}

const TONE_VALUE: Record<KpiTone, string> = {
  neutral: 'text-foreground',
  good: 'text-emerald-500',
  warn: 'text-amber-500',
  bad: 'text-red-500',
}

interface KpiCardProps {
  label: string
  /** Pre-formatted primary value ("92%", "₹1.2L", "38"). */
  value: string
  icon: ComponentType<{ className?: string }>
  /** Operational colour cue derived from deterministic thresholds. */
  tone?: KpiTone
  /** Supporting context line under the value. */
  subtitle?: string
  /**
   * Optional destination — makes every KPI a doorway into the
   * workflow that acts on it (SEE → UNDERSTAND → ACT).
   */
  href?: string
}

export function KpiCard({
  label,
  value,
  icon: Icon,
  tone = 'neutral',
  subtitle,
  href,
}: KpiCardProps) {
  return (
    <Link
      href={href ?? '#'}
      aria-disabled={!href}
      className={cn(
        'group relative block overflow-hidden rounded-xl border border-border bg-card p-4 transition-colors sm:p-5',
        href ? 'hover:border-primary/40 hover:bg-accent/30' : 'pointer-events-none',
      )}
    >
      {/* Tone accent — thin, top-left, no gradients */}
      <span
        className={cn(
          'absolute inset-x-0 top-0 h-0.5 transition-opacity',
          TONE_BAR[tone],
          tone === 'neutral' ? 'opacity-60' : 'opacity-90',
        )}
        aria-hidden
      />
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {label}
        </p>
        <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground transition-colors group-hover:text-foreground">
          <Icon className="size-3.5" />
        </div>
      </div>
      <p
        className={cn(
          'mt-2 text-[26px] font-bold leading-none tracking-tight tabular-nums sm:text-[28px]',
          TONE_VALUE[tone],
        )}
      >
        {value}
      </p>
      {subtitle ? (
        <p className="mt-2 line-clamp-1 text-xs text-muted-foreground" title={subtitle}>
          {subtitle}
        </p>
      ) : null}
    </Link>
  )
}

/** Loading placeholder matching the KPI card footprint. */
export function KpiCardSkeleton() {
  return (
    <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex items-start justify-between gap-2">
        <div className="h-3 w-24 animate-pulse rounded-md bg-muted" />
        <div className="size-7 animate-pulse rounded-lg bg-muted" />
      </div>
      <div className="mt-3 h-7 w-20 animate-pulse rounded-md bg-muted" />
      <div className="mt-2 h-3 w-28 animate-pulse rounded-md bg-muted" />
    </div>
  )
}

/** Panel-level section shell shared across dashboard blocks. */
export function SectionPanel({
  title,
  description,
  children,
  action,
}: {
  title: string
  description?: string
  children: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-foreground">{title}</h2>
          {description ? (
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {action}
      </header>
      {children}
    </section>
  )
}
