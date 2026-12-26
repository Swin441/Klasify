"use client";
import { apiFetch } from "@/lib/api-client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/currency";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ConfirmDeleteDialog } from "@/components/coaching/confirm-delete-dialog";
import { BatchOperationsSheet } from "@/components/students/batch-operations-sheet";

interface Exam { id: string; name: string; }
interface Course { id: string; name: string; exam?: Exam | null; }
interface Batch {
  id: string; course_id?: string | null;
  name?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  class_timing?: string | null;
  mode?: string | null;
  capacity?: number | null;
  fee?: number | null;
  status?: string | null;
  created_at: string;
  course?: Course | null;
}

export default function BatchesPage() {
  const t = useTranslations("CoachingCatalog");
  const router = useRouter();
  const { canSendMessages, defaultCurrency } = useAuth();

  const [batches, setBatches] = useState<Batch[]>([]);
  const [courseMap, setCourseMap] = useState<Map<string, Course>>(new Map());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [remainingId, setRemainingId] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  // Batch whose student-operations sheet is open (Phase 4).
  const [operationsBatchId, setOperationsBatchId] = useState<string | null>(null);

  const fetchBatches = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [batchesResp, coursesResp] = await Promise.all([
        fetch("/api/batches"),
        fetch("/api/courses"),
      ]);
      if (!batchesResp.ok) throw new Error((await batchesResp.json()).error ?? `HTTP ${batchesResp.status}`);
      if (!coursesResp.ok) throw new Error((await coursesResp.json()).error ?? `HTTP ${coursesResp.status}`);
      const batchesData = await batchesResp.json();
      const coursesData = await coursesResp.json();
      setBatches(batchesData?.batches ?? []);
      const map = new Map<string, Course>();
      for (const c of coursesData?.courses ?? []) map.set(c.id, c);
      setCourseMap(map);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : t("loadErrorBatches"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { void fetchBatches(); }, [fetchBatches]);

  const handleDelete = async () => {
    if (!remainingId) return;
    setRemoving(true);
    try {
      const resp = await apiFetch(`/api/batches/${remainingId}`, { method: "DELETE" });
      if (!resp.ok) throw new Error((await resp.json()).error ?? `HTTP ${resp.status}`);
      toast.success(t("batchDeleted"));
      setRemainingId(null);
      void fetchBatches();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("deleteError"));
    } finally {
      setRemoving(false);
    }
  };

  if (loading) return <p className="text-muted-foreground">{t("loadingBatches")}</p>;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-bold text-foreground">{t("batchesTitle")}</h1>
        {canSendMessages && (
          <Button onClick={() => router.push("/coaching-catalog/batches/new")}>
            <Plus className="mr-1 size-4" />{t("createBatch")}
          </Button>
        )}
      </div>

      {batches.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center">
          <p className="font-medium text-foreground">{t("noBatches")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t("noBatchesHint")}</p>
          {canSendMessages && (
            <Button
              className="mt-4"
              onClick={() => router.push("/coaching-catalog/batches/new")}
            >
              <Plus className="mr-1 size-4" />{t("createBatch")}
            </Button>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("name")}</TableHead>
                <TableHead>{t("course")}</TableHead>
                <TableHead>{t("exam")}</TableHead>
                <TableHead>{t("startDate")}</TableHead>
                <TableHead>{t("endDate")}</TableHead>
                <TableHead>{t("classTiming")}</TableHead>
                <TableHead>{t("mode")}</TableHead>
                <TableHead>{t("capacity")}</TableHead>
                <TableHead>{t("fee")}</TableHead>
                <TableHead>{t("status")}</TableHead>
                <TableHead>{t("created")}</TableHead>
                <TableHead className="text-right">{t("actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {batches.map((batch) => {
                const course = batch.course ?? (batch.course_id ? courseMap.get(batch.course_id) : null);
                return (
                  <TableRow key={batch.id}>
                    <TableCell className="font-medium text-foreground">{batch.name ?? "-"}</TableCell>
                    <TableCell>{course?.name ?? batch.course_id ?? "-"}</TableCell>
                    <TableCell>{course?.exam?.name ?? "-"}</TableCell>
                    <TableCell>{batch.start_date ?? "-"}</TableCell>
                    <TableCell>{batch.end_date ?? "-"}</TableCell>
                    <TableCell>{batch.class_timing ?? "-"}</TableCell>
                    <TableCell>{batch.mode ?? "-"}</TableCell>
                    <TableCell>{batch.capacity ?? "-"}</TableCell>
                    <TableCell>{batch.fee != null ? formatCurrency(batch.fee, defaultCurrency) : "-"}</TableCell>
                    <TableCell>{batch.status ?? "-"}</TableCell>
                    <TableCell>{new Date(batch.created_at).toLocaleDateString()}</TableCell>
                    <TableCell className="space-x-3 text-right">
                      <button
                        type="button"
                        onClick={() => setOperationsBatchId(batch.id)}
                        className="text-primary hover:underline"
                      >
                        Students
                      </button>
                      <Link href={`/coaching-catalog/batches/${batch.id}/edit`} className="text-primary hover:underline">{t("edit")}</Link>
                      {canSendMessages && (
                        <button type="button" onClick={() => setRemainingId(batch.id)} className="text-destructive hover:underline">{t("delete")}</button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <ConfirmDeleteDialog
        open={remainingId !== null}
        title={t("deleteBatchConfirm")}
        description={t("deleteBatchHint")}
        confirmLabel={t("delete")}
        cancelLabel={t("cancel")}
        pending={removing}
        onConfirm={() => void handleDelete()}
        onCancel={() => setRemainingId(null)}
      />

      {/* Phase 4 — batch student operations. The batch object comes from
          the already-loaded list (course/exam resolved below), so the
          sheet needs no extra fetch for batch metadata. */}
      {(() => {
        const batch = batches.find((b) => b.id === operationsBatchId) ?? null;
        if (!batch) return null;
        const course = batch.course ?? (batch.course_id ? courseMap.get(batch.course_id) : null);
        return (
          <BatchOperationsSheet
            open={operationsBatchId !== null}
            onOpenChange={(open) => {
              if (!open) setOperationsBatchId(null);
            }}
            batch={{
              id: batch.id,
              name: batch.name ?? "",
              status: batch.status ?? null,
              classTiming: batch.class_timing ?? null,
              startDate: batch.start_date ?? null,
              endDate: batch.end_date ?? null,
              mode: batch.mode ?? null,
              capacity: batch.capacity ?? null,
              fee: batch.fee ?? null,
            }}
            courseName={course?.name ?? null}
            examName={course?.exam?.name ?? null}
            defaultCurrency={defaultCurrency}
            canEdit={canSendMessages}
          />
        );
      })()}
    </div>
  );
}
