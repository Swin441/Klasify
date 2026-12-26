"use client";
import { apiFetch } from "@/lib/api-client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ConfirmDeleteDialog } from "@/components/coaching/confirm-delete-dialog";

interface ExamRow {
  id: string;
  name: string;
  category?: string | null;
  is_active: boolean;
  created_at: string;
}

export default function ExamsPage() {
  const t = useTranslations("CoachingCatalog");
  const router = useRouter();
  const { canSendMessages } = useAuth();
  const [exams, setExams] = useState<ExamRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [remainingId, setRemainingId] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const fetchExams = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const resp = await fetch("/api/exams");
      if (!resp.ok) {
        const body = await resp.json();
        throw new Error(body?.error ?? `HTTP ${resp.status}`);
      }
      const data = await resp.json();
      setExams(data?.exams ?? []);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : t("loadErrorExams"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void fetchExams();
  }, [fetchExams]);

  const handleDelete = async () => {
    if (!remainingId) return;
    setRemoving(true);
    try {
      const resp = await apiFetch(`/api/exams/${remainingId}`, { method: "DELETE" });
      if (!resp.ok) {
        const body = await resp.json();
        throw new Error(body?.error ?? `HTTP ${resp.status}`);
      }
      toast.success(t("examDeleted"));
      setRemainingId(null);
      void fetchExams();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("loadErrorExams"));
    } finally {
      setRemoving(false);
    }
  };

  if (loading) {
    return <p className="text-muted-foreground">{t("loadingExams")}</p>;
  }

  if (loadError) {
    return (
      <div className="space-y-2">
        <p className="text-destructive">{loadError}</p>
        <Button variant="outline" size="sm" onClick={() => void fetchExams()}>
          {t("retry")}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-bold text-foreground">{t("examsTitle")}</h1>
        {canSendMessages && (
          <Button onClick={() => router.push("/coaching-catalog/exams/new")}>
            <Plus className="mr-1 size-4" />
            {t("createExam")}
          </Button>
        )}
      </div>

      {exams.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center">
          <p className="font-medium text-foreground">{t("noExams")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t("noExamsHint")}</p>
          {canSendMessages && (
            <Button
              className="mt-4"
              onClick={() => router.push("/coaching-catalog/exams/new")}
            >
              <Plus className="mr-1 size-4" />
              {t("createExam")}
            </Button>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("name")}</TableHead>
                <TableHead>{t("category")}</TableHead>
                <TableHead>{t("status")}</TableHead>
                <TableHead>{t("created")}</TableHead>
                <TableHead className="text-right">{t("actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {exams.map((exam) => (
                <TableRow key={exam.id}>
                  <TableCell className="font-medium text-foreground">
                    {exam.name}
                  </TableCell>
                  <TableCell>{exam.category ?? "-"}</TableCell>
                  <TableCell>
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        exam.is_active
                          ? "bg-primary/15 text-primary"
                          : "bg-muted text-muted-foreground"
                      }`}
                    >
                      {exam.is_active ? t("active") : t("inactive")}
                    </span>
                  </TableCell>
                  <TableCell>
                    {new Date(exam.created_at).toLocaleDateString()}
                  </TableCell>
                  <TableCell className="space-x-3 text-right">
                    <Link
                      href={`/coaching-catalog/exams/${exam.id}/edit`}
                      className="text-primary hover:underline"
                    >
                      {t("edit")}
                    </Link>
                    {canSendMessages && (
                      <button
                        type="button"
                        onClick={() => setRemainingId(exam.id)}
                        className="text-destructive hover:underline"
                      >
                        {t("delete")}
                      </button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <ConfirmDeleteDialog
        open={remainingId !== null}
        title={t("deleteExamConfirm")}
        description={t("deleteExamHint")}
        confirmLabel={t("delete")}
        cancelLabel={t("cancel")}
        pending={removing}
        onConfirm={() => void handleDelete()}
        onCancel={() => setRemainingId(null)}
      />
    </div>
  );
}