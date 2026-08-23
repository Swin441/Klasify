'use client';

// Admissions operations page (/admissions).
//
// Daily-operations surface over the existing account-scoped backend:
//   - loads every admission of the authenticated account via
//     GET /api/admissions (account derived server-side; RLS is the
//     final boundary — this page never sends or trusts an account id),
//   - search (student/contact name, phone) and filters run client-side:
//     per-institute datasets are MVP-small and the list endpoint has
//     no text-search support yet,
//   - desktop renders the full CRM table; mobile falls back to a
//     tappable card list,
//   - clicking a row opens AdmissionDetailSheet (edit / payments /
//     student profile / cancel live there).
//
// Strings are inline English on purpose — same as the other CRM
// surfaces (follow-ups / pipelines).

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronRight,
  GraduationCap,
  RotateCcw,
  Search,
  SearchX,
  TriangleAlert,
} from 'lucide-react';
import type { AccountMember } from '@/types';
import type { AdmissionDetailRow } from '@/lib/admissions/service';
import {
  ADMISSION_STATUSES,
  PAYMENT_STATUSES,
  remainingBalance,
} from '@/lib/admissions/validation';
import {
  formatAdmissionDate,
  matchesAdmissionSearch,
} from '@/lib/admissions/ui';
import { formatCurrency } from '@/lib/currency';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  AdmissionStatusBadge,
  PaymentStatusBadge,
} from '@/components/admissions/admission-status-badge';
import { useAuth } from '@/hooks/use-auth';
import { AdmissionDetailSheet } from '@/components/admissions/admission-detail-sheet';

interface CourseOption {
  id: string;
  name: string;
}
interface BatchOption {
  id: string;
  name: string;
  course_id: string;
}

interface Filters {
  query: string;
  status: string;
  paymentStatus: string;
  courseId: string;
  batchId: string;
  from: string;
  to: string;
}

const EMPTY_FILTERS: Filters = {
  query: '',
  status: '',
  paymentStatus: '',
  courseId: '',
  batchId: '',
  from: '',
  to: '',
};

const SELECT_CLASS =
  'h-9 rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60';

/** True when admission_date (YYYY-MM-DD) sits inside [from, to]. */
function withinDateRange(date: string, from: string, to: string): boolean {
  if (from && date < from) return false;
  if (to && date > to) return false;
  return true;
}

export default function AdmissionsPage() {
  const { defaultCurrency, canSendMessages } = useAuth();
  const canEdit = canSendMessages;

  const [admissions, setAdmissions] = useState<AdmissionDetailRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);

  // Filter option sources (all account-scoped endpoints).
  const [courses, setCourses] = useState<CourseOption[]>([]);
  const [batches, setBatches] = useState<BatchOption[]>([]);
  const [members, setMembers] = useState<AccountMember[]>([]);

  // Detail sheet state.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const loadAdmissions = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const resp = await fetch('/api/admissions');
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(
          body?.error ?? `Could not load admissions (HTTP ${resp.status})`,
        );
      }
      setAdmissions((body?.admissions ?? []) as AdmissionDetailRow[]);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : 'Could not load admissions',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdmissions();
  }, [loadAdmissions]);

  // Options for the course/batch/counsellor filters.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [coursesResp, batchesResp, membersResp] = await Promise.all([
          fetch('/api/courses'),
          fetch('/api/batches'),
          fetch('/api/account/members'),
        ]);
        const coursesBody = await coursesResp.json().catch(() => null);
        const batchesBody = await batchesResp.json().catch(() => null);
        const membersBody = await membersResp.json().catch(() => null);
        if (cancelled) return;
        setCourses((coursesBody?.courses ?? []) as CourseOption[]);
        setBatches((batchesBody?.batches ?? []) as BatchOption[]);
        setMembers((membersBody?.members ?? []) as AccountMember[]);
      } catch {
        // Filters degrade to empty selects; the list still works.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function updateFilter<K extends keyof Filters>(key: K, value: string) {
    setFilters((current) => ({
      ...current,
      // A course change invalidates a batch choice from another course.
      ...(key === 'courseId' ? { batchId: '' } : {}),
      [key]: value,
    }));
  }

  const filtersActive =
    filters.query.trim() !== '' ||
    filters.status !== '' ||
    filters.paymentStatus !== '' ||
    filters.courseId !== '' ||
    filters.batchId !== '' ||
    filters.from !== '' ||
    filters.to !== '';

  const filtered = useMemo(() => {
    return admissions.filter(
      (row) =>
        matchesAdmissionSearch(row, filters.query) &&
        (!filters.status || row.status === filters.status) &&
        (!filters.paymentStatus ||
          row.payment_status === filters.paymentStatus) &&
        (!filters.courseId || row.course_id === filters.courseId) &&
        (!filters.batchId || row.batch_id === filters.batchId) &&
        withinDateRange(row.admission_date, filters.from, filters.to),
    );
  }, [admissions, filters]);

  function handleChanged(updated: AdmissionDetailRow) {
    setAdmissions((current) =>
      current.map((row) => (row.id === updated.id ? updated : row)),
    );
  }

  function openDetail(id: string) {
    setSelectedId(id);
    setDetailOpen(true);
  }

  function counsellorName(row: AdmissionDetailRow): string | null {
    if (row.counsellor_name) return row.counsellor_name;
    if (!row.counsellor_id) return null;
    const member = members.find((m) => m.user_id === row.counsellor_id);
    return member ? member.full_name || member.email || null : null;
  }

  const batchChoices = filters.courseId
    ? batches.filter((batch) => batch.course_id === filters.courseId)
    : batches;

  const filterBar = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-[200px] flex-1">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label="Search admissions"
          placeholder="Search student or phone…"
          className="pl-8"
          value={filters.query}
          onChange={(event) => updateFilter('query', event.target.value)}
        />
      </div>

      <select
        aria-label="Filter by admission status"
        className={`${SELECT_CLASS} w-full min-w-[130px] sm:w-auto`}
        value={filters.status}
        onChange={(event) => updateFilter('status', event.target.value)}
      >
        <option value="">All statuses</option>
        {ADMISSION_STATUSES.map((status) => (
          <option key={status} value={status}>
            {status}
          </option>
        ))}
      </select>

      <select
        aria-label="Filter by payment status"
        className={`${SELECT_CLASS} w-full min-w-[130px] sm:w-auto`}
        value={filters.paymentStatus}
        onChange={(event) => updateFilter('paymentStatus', event.target.value)}
      >
        <option value="">All payments</option>
        {PAYMENT_STATUSES.map((status) => (
          <option key={status} value={status}>
            {status}
          </option>
        ))}
      </select>

      <select
        aria-label="Filter by course"
        className={`${SELECT_CLASS} w-full min-w-[140px] sm:w-auto`}
        value={filters.courseId}
        onChange={(event) => updateFilter('courseId', event.target.value)}
      >
        <option value="">All courses</option>
        {courses.map((course) => (
          <option key={course.id} value={course.id}>
            {course.name}
          </option>
        ))}
      </select>

      <select
        aria-label="Filter by batch"
        className={`${SELECT_CLASS} w-full min-w-[140px] sm:w-auto`}
        value={filters.batchId}
        onChange={(event) => updateFilter('batchId', event.target.value)}
      >
        <option value="">All batches</option>
        {batchChoices.map((batch) => (
          <option key={batch.id} value={batch.id}>
            {batch.name}
          </option>
        ))}
      </select>

      <div className="flex items-center gap-2">
        <Input
          aria-label="Admitted from date"
          type="date"
          title="Admitted from"
          value={filters.from}
          onChange={(event) => updateFilter('from', event.target.value)}
        />
        <span className="text-xs text-muted-foreground">–</span>
        <Input
          aria-label="Admitted to date"
          type="date"
          title="Admitted to"
          value={filters.to}
          onChange={(event) => updateFilter('to', event.target.value)}
        />
        {filtersActive ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setFilters(EMPTY_FILTERS)}
            title="Clear all filters"
          >
            <RotateCcw className="size-3.5" />
            Clear
          </Button>
        ) : null}
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Admissions</h1>
        <p className="text-sm text-muted-foreground">
          Enrolled students, fees and payment tracking.
        </p>
      </div>

      {filterBar}

      {loading ? (
        <div className="space-y-2">
          {[1, 2, 3, 4, 5].map((row) => (
            <div
              key={row}
              className="h-12 animate-pulse rounded-xl bg-muted/40"
            />
          ))}
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-dashed border-border px-6 py-12 text-center">
          <TriangleAlert className="mx-auto size-8 text-red-400" />
          <h2 className="mt-3 text-base font-medium text-foreground">
            Could not load admissions
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{loadError}</p>
          <Button className="mt-4" onClick={() => void loadAdmissions()}>
            <RotateCcw className="mr-1.5 size-4" />
            Retry
          </Button>
        </div>
      ) : filtered.length === 0 ? (
        admissions.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-6 py-16 text-center">
            <GraduationCap className="mx-auto size-10 text-muted-foreground" />
            <h2 className="mt-4 text-lg font-medium text-foreground">
              No admissions yet
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Convert a qualified deal from your pipeline to create the first
              admission.
            </p>
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-border px-6 py-16 text-center">
            <SearchX className="mx-auto size-10 text-muted-foreground" />
            <h2 className="mt-4 text-lg font-medium text-foreground">
              No admissions match
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Try a different search or clear the filters.
            </p>
            <Button
              variant="outline"
              className="mt-4"
              onClick={() => setFilters(EMPTY_FILTERS)}
            >
              <RotateCcw className="mr-1.5 size-4" />
              Clear filters
            </Button>
          </div>
        )
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden overflow-x-auto rounded-xl border border-border bg-card md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Student</TableHead>
                  <TableHead>Course</TableHead>
                  <TableHead>Batch</TableHead>
                  <TableHead>Admitted</TableHead>
                  <TableHead className="text-right">Total fee</TableHead>
                  <TableHead className="text-right">Paid</TableHead>
                  <TableHead className="text-right">Balance</TableHead>
                  <TableHead>Payment</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Counsellor</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((row) => {
                  const balance = remainingBalance(
                    Number(row.total_fee ?? 0),
                    Number(row.amount_paid ?? 0),
                  );
                  return (
                    <TableRow
                      key={row.id}
                      className="cursor-pointer"
                      onClick={() => openDetail(row.id)}
                    >
                      <TableCell>
                        <p className="font-medium text-foreground">
                          {row.contact?.name || 'Unnamed student'}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {row.contact?.phone ?? ''}
                        </p>
                      </TableCell>
                      <TableCell>{row.course?.name ?? '—'}</TableCell>
                      <TableCell>{row.batch?.name ?? '—'}</TableCell>
                      <TableCell>
                        {formatAdmissionDate(row.admission_date)}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatCurrency(
                          Number(row.total_fee ?? 0),
                          defaultCurrency,
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatCurrency(
                          Number(row.amount_paid ?? 0),
                          defaultCurrency,
                        )}
                      </TableCell>
                      <TableCell
                        className={`text-right ${
                          balance > 0
                            ? 'font-medium text-amber-600 dark:text-amber-400'
                            : 'text-muted-foreground'
                        }`}
                      >
                        {formatCurrency(balance, defaultCurrency)}
                      </TableCell>
                      <TableCell>
                        <PaymentStatusBadge paymentStatus={row.payment_status} />
                      </TableCell>
                      <TableCell>
                        <AdmissionStatusBadge status={row.status} />
                      </TableCell>
                      <TableCell>{counsellorName(row) ?? '—'}</TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={(event) => {
                            event.stopPropagation();
                            openDetail(row.id);
                          }}
                        >
                          View
                          <ChevronRight className="ml-1 size-3.5" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          {/* Mobile cards */}
          <div className="grid gap-2 md:hidden">
            {filtered.map((row) => {
              const balance = remainingBalance(
                Number(row.total_fee ?? 0),
                Number(row.amount_paid ?? 0),
              );
              return (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => openDetail(row.id)}
                  className="rounded-xl border border-border bg-card p-3 text-left shadow-sm transition-colors hover:bg-muted/40"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">
                        {row.contact?.name || 'Unnamed student'}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {row.contact?.phone ?? ''}
                      </p>
                    </div>
                    <ChevronRight className="mt-1 size-4 shrink-0 text-muted-foreground" />
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <PaymentStatusBadge paymentStatus={row.payment_status} />
                    <AdmissionStatusBadge status={row.status} />
                  </div>

                  <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <dt className="text-muted-foreground">Total</dt>
                      <dd className="font-medium text-foreground">
                        {formatCurrency(
                          Number(row.total_fee ?? 0),
                          defaultCurrency,
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Paid</dt>
                      <dd className="font-medium text-emerald-500 dark:text-emerald-400">
                        {formatCurrency(
                          Number(row.amount_paid ?? 0),
                          defaultCurrency,
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Balance</dt>
                      <dd
                        className={`font-medium ${
                          balance > 0
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-muted-foreground'
                        }`}
                      >
                        {formatCurrency(balance, defaultCurrency)}
                      </dd>
                    </div>
                  </dl>

                  <p className="mt-2 truncate text-xs text-muted-foreground">
                    {[
                      row.course?.name,
                      row.batch?.name,
                      formatAdmissionDate(row.admission_date),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </button>
              );
            })}
          </div>
        </>
      )}

      {/* Count line for quick scanning */}
      {!loading && !loadError && admissions.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          Showing {filtered.length} of {admissions.length} admissions
        </p>
      ) : null}

      <AdmissionDetailSheet
        open={detailOpen}
        onOpenChange={setDetailOpen}
        admissionId={selectedId}
        canEdit={canEdit}
        onChanged={handleChanged}
      />
    </div>
  );
}
