'use client';

// ============================================================
// Student Directory (/students) — Phase 4.
//
// The operational student layer built entirely on the canonical
// existing model:
//
//     student = admitted contact + admission + student profile
//
// A row here IS an admission (the enrollment record). No separate
// students/enrollments table exists or is needed; batch membership
// comes from admissions.batch_id and every read flows through the
// account-scoped GET /api/admissions endpoint (account derived
// server-side; RLS is the final boundary).
//
// Search + filters are client-side over the fetched account data,
// exactly like /admissions. Clicking a row opens the canonical
// StudentDetailSheet shared with Batch Operations.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronRight,
  GraduationCap,
  RotateCcw,
  Search,
  SearchX,
  TriangleAlert,
  UserRound,
} from 'lucide-react';
import Link from 'next/link';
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
import { StudentDetailSheet } from '@/components/students/student-detail-sheet';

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
}

const EMPTY_FILTERS: Filters = {
  query: '',
  status: '',
  paymentStatus: '',
  courseId: '',
  batchId: '',
};

const SELECT_CLASS =
  'h-9 rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60';

export default function StudentsPage() {
  const { defaultCurrency, canSendMessages } = useAuth();
  const canEdit = canSendMessages;

  const [students, setStudents] = useState<AdmissionDetailRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);

  // Filter option sources (account-scoped catalog + members).
  const [courses, setCourses] = useState<CourseOption[]>([]);
  const [batches, setBatches] = useState<BatchOption[]>([]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const loadStudents = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const resp = await fetch('/api/admissions');
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(
          body?.error ?? `Could not load students (HTTP ${resp.status})`,
        );
      }
      setStudents((body?.admissions ?? []) as AdmissionDetailRow[]);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : 'Could not load students',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStudents();
  }, [loadStudents]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [coursesResp, batchesResp] = await Promise.all([
          fetch('/api/courses'),
          fetch('/api/batches'),
        ]);
        const coursesBody = await coursesResp.json().catch(() => null);
        const batchesBody = await batchesResp.json().catch(() => null);
        if (cancelled) return;
        setCourses((coursesBody?.courses ?? []) as CourseOption[]);
        setBatches((batchesBody?.batches ?? []) as BatchOption[]);
      } catch {
        // Filters degrade to empty selects; the directory still works.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function updateFilter<K extends keyof Filters>(key: K, value: string) {
    setFilters((current) => ({
      ...current,
      ...(key === 'courseId' ? { batchId: '' } : {}),
      [key]: value,
    }));
  }

  const filtersActive =
    filters.query.trim() !== '' ||
    filters.status !== '' ||
    filters.paymentStatus !== '' ||
    filters.courseId !== '' ||
    filters.batchId !== '';

  const filtered = useMemo(() => {
    return students.filter(
      (row) =>
        matchesAdmissionSearch(row, filters.query) &&
        (!filters.status || row.status === filters.status) &&
        (!filters.paymentStatus ||
          row.payment_status === filters.paymentStatus) &&
        (!filters.courseId || row.course_id === filters.courseId) &&
        (!filters.batchId || row.batch_id === filters.batchId),
    );
  }, [students, filters]);

  function handleChanged(updated: AdmissionDetailRow) {
    setStudents((current) =>
      current.map((row) => (row.id === updated.id ? updated : row)),
    );
  }

  function openStudent(id: string) {
    setSelectedId(id);
    setDetailOpen(true);
  }

  const batchChoices = filters.courseId
    ? batches.filter((batch) => batch.course_id === filters.courseId)
    : batches;

  const filterBar = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-[200px] flex-1">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label="Search students"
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
  );

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Students</h1>
        <p className="text-sm text-muted-foreground">
          Everyone admitted across your courses and batches.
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
            Could not load students
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{loadError}</p>
          <Button className="mt-4" onClick={() => void loadStudents()}>
            <RotateCcw className="mr-1.5 size-4" />
            Retry
          </Button>
        </div>
      ) : filtered.length === 0 ? (
        students.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-6 py-16 text-center">
            <GraduationCap className="mx-auto size-10 text-muted-foreground" />
            <h2 className="mt-4 text-lg font-medium text-foreground">
              No students yet
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Students appear here automatically when a qualified deal is
              converted to an admission.
            </p>
            <Button render={<Link href="/pipelines" />} className="mt-4">
              Open pipelines
            </Button>
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-border px-6 py-16 text-center">
            <SearchX className="mx-auto size-10 text-muted-foreground" />
            <h2 className="mt-4 text-lg font-medium text-foreground">
              No students match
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
                  <TableHead>Phone</TableHead>
                  <TableHead>Course</TableHead>
                  <TableHead>Batch</TableHead>
                  <TableHead>Admitted</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Payment</TableHead>
                  <TableHead className="text-right">Balance</TableHead>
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
                      onClick={() => openStudent(row.id)}
                    >
                      <TableCell className="font-medium text-foreground">
                        {row.contact?.name || 'Unnamed student'}
                      </TableCell>
                      <TableCell>{row.contact?.phone ?? '—'}</TableCell>
                      <TableCell>{row.course?.name ?? '—'}</TableCell>
                      <TableCell>{row.batch?.name ?? '—'}</TableCell>
                      <TableCell>
                        {formatAdmissionDate(row.admission_date)}
                      </TableCell>
                      <TableCell>
                        <AdmissionStatusBadge status={row.status} />
                      </TableCell>
                      <TableCell>
                        <PaymentStatusBadge paymentStatus={row.payment_status} />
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
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={(event) => {
                            event.stopPropagation();
                            openStudent(row.id);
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
                  onClick={() => openStudent(row.id)}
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
                    <AdmissionStatusBadge status={row.status} />
                    <PaymentStatusBadge paymentStatus={row.payment_status} />
                  </div>

                  <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <dt className="text-muted-foreground">Course</dt>
                      <dd className="truncate font-medium text-foreground">
                        {row.course?.name ?? '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Batch</dt>
                      <dd className="truncate font-medium text-foreground">
                        {row.batch?.name ?? '—'}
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
                    Admitted {formatAdmissionDate(row.admission_date)}
                  </p>
                </button>
              );
            })}
          </div>
        </>
      )}

      {/* Count line for quick scanning */}
      {!loading && !loadError && students.length > 0 ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <UserRound className="size-3.5" />
          Showing {filtered.length} of {students.length} students
        </p>
      ) : null}

      <StudentDetailSheet
        open={detailOpen}
        onOpenChange={setDetailOpen}
        admissionId={selectedId}
        canEdit={canEdit}
        defaultCurrency={defaultCurrency}
        onChanged={handleChanged}
      />
    </div>
  );
}
