'use client'

// ============================================================
// Intelligence charts — Phase 11.
//
// Two operationally meaningful charts, both rendered with the
// vendored Tremor BarChart (recharts) already used elsewhere in the
// app. Charts exist only where they add understanding:
//
//   AttendanceTrendCard — stacked present/late/absent bars per day
//   (late counts as attended; the stack makes the composition of the
//   headline percentage visible at a glance).
//
//   CollectionsCard — money received per day across the period,
//   straight from the payments ledger.
//
// Both zero-fill quiet days (the API sends complete series) and fall
// back to an honest empty state when the period had no activity.
// ============================================================

import { CalendarCheck, IndianRupee } from 'lucide-react'

import { BarChart } from '@/components/tremor/bar-chart'
import type {
  AttendanceDailyPoint,
  CollectionsDailyPoint,
} from '@/lib/intelligence/types'
import { SectionPanel } from './kpi-card'

function shortDayLabel(key: string): string {
  const [y, m, d] = key.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function AttendanceTrendCard({
  daily,
}: {
  daily: readonly AttendanceDailyPoint[]
}) {
  const hasActivity = daily.some(
    (p) => p.present + p.late + p.absent > 0,
  )
  const data = daily.map((p) => ({
    date: shortDayLabel(p.date),
    Present: p.present,
    Late: p.late,
    Absent: p.absent,
  }))

  return (
    <SectionPanel
      title="Attendance trend"
      description="Marks per day — late counts as attended."
      action={
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CalendarCheck className="size-3.5" aria-hidden />
          {daily.filter((p) => p.present + p.late + p.absent > 0).length} active day
          {daily.filter((p) => p.present + p.late + p.absent > 0).length === 1 ? '' : 's'}
        </span>
      }
    >
      <div className="h-64 px-4 py-4 sm:px-5">
        {!hasActivity ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border text-center">
            <p className="text-sm font-medium text-muted-foreground">No attendance yet</p>
            <p className="text-xs text-muted-foreground">
              Bars appear once sessions are marked in this period.
            </p>
          </div>
        ) : (
          <BarChart
            data={data}
            index="date"
            categories={['Present', 'Late', 'Absent']}
            colors={['emerald', 'amber', 'pink']}
            type="stacked"
            allowDecimals={false}
            yAxisWidth={36}
            showLegend
          />
        )}
      </div>
    </SectionPanel>
  )
}

export function CollectionsCard({
  daily,
  currency,
  totalInRange,
}: {
  daily: readonly CollectionsDailyPoint[]
  currency: string
  totalInRange: number
}) {
  const symbol =
    currency === 'INR'
      ? '₹'
      : currency === 'EUR'
        ? '€'
        : currency === 'GBP'
          ? '£'
          : '$'
  const hasActivity = daily.some((p) => p.amount > 0)
  const data = daily.map((p) => ({
    date: shortDayLabel(p.date),
    Collected: Math.round(p.amount * 100) / 100,
  }))

  return (
    <SectionPanel
      title="Collections"
      description={`Received in period: ${symbol}${totalInRange.toLocaleString('en-IN')}`}
    >
      <div className="h-64 px-4 py-4 sm:px-5">
        {!hasActivity ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border text-center">
            <IndianRupee className="size-5 text-muted-foreground" />
            <p className="text-sm font-medium text-muted-foreground">No payments yet</p>
            <p className="text-xs text-muted-foreground">
              Receipts recorded against student fees appear here.
            </p>
          </div>
        ) : (
          <BarChart
            data={data}
            index="date"
            categories={['Collected']}
            colors={['violet']}
            allowDecimals={false}
            yAxisWidth={44}
            valueFormatter={(value: number) => `${symbol}${value.toLocaleString('en-IN')}`}
          />
        )}
      </div>
    </SectionPanel>
  )
}

/** Loading placeholder matching both chart footprints. */
export function ChartSkeleton() {
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      <header className="border-b border-border px-4 py-3 sm:px-5">
        <div className="h-3 w-32 animate-pulse rounded-md bg-muted" />
        <div className="mt-1.5 h-2.5 w-48 max-w-full animate-pulse rounded-md bg-muted" />
      </header>
      <div className="h-64 animate-pulse px-4 py-4 sm:px-5">
        <div className="h-full w-full rounded-lg bg-muted" />
      </div>
    </section>
  )
}
