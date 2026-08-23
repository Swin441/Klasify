"use client";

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

interface Exam { id: string; name: string; }
interface Course {
  id: string; name: string;
  exam?: Exam | null;
  duration_weeks?: number | null;
  fee?: number | null;
  mode?: string | null;
  status?: string | null;
  created_at: string;
}

export default function CoursesPage() {
  const t = useTranslations("CoachingCatalog");
  const router = useRouter();
  const { canSendMessages, defaultCurrency } = useAuth();

  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [remainingId, setRemainingId] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const fetchCourses = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const resp = await fetch("/api/courses");
      if (!resp.ok) throw new Error((await resp.json()).error ?? `HTTP ${resp.status}`);
      const data = await resp.json();
      setCourses(data?.courses ?? []);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : t("loadErrorCourses"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { void fetchCourses(); }, [fetchCourses]);

  const handleDelete = async () => {
    if (!remainingId) return;
    setRemoving(true);
    try {
      const resp = await fetch(`/api/courses/${remainingId}`, { method: "DELETE" });
      if (!resp.ok) throw new Error((await resp.json()).error ?? `HTTP ${resp.status}`);
      toast.success(t("courseDeleted"));
      setRemainingId(null);
      void fetchCourses();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("deleteError"));
    } finally {
      setRemoving(false);
    }
  };

  if (loading) return <p className="text-muted-foreground">{t("loadingCourses")}</p>;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-bold text-foreground">{t("coursesTitle")}</h1>
        {canSendMessages && (
          <Button onClick={() => router.push("/coaching-catalog/courses/new")}>
            <Plus className="mr-1 size-4" />{t("createCourse")}
          </Button>
        )}
      </div>

      {courses.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center">
          <p className="font-medium text-foreground">{t("noCourses")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t("noCoursesHint")}</p>
          {canSendMessages && (
            <Button className="mt-4" onClick={() => router.push("/coaching-catalog/courses/new")}>
              <Plus className="mr-1 size-4" />{t("createCourse")}
            </Button>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("name")}</TableHead>
                <TableHead>{t("exam")}</TableHead>
                <TableHead>{t("duration")}</TableHead>
                <TableHead>{t("fee")}</TableHead>
                <TableHead>{t("mode")}</TableHead>
                <TableHead>{t("status")}</TableHead>
                <TableHead>{t("created")}</TableHead>
                <TableHead className="text-right">{t("actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {courses.map((course) => (
                <TableRow key={course.id}>
                  <TableCell className="font-medium text-foreground">{course.name}</TableCell>
                  <TableCell>{course.exam?.name ?? "-"}</TableCell>
                  <TableCell>{course.duration_weeks ? `${course.duration_weeks} ${t("weeks")}` : "-"}</TableCell>
                  <TableCell>{course.fee != null ? formatCurrency(course.fee, defaultCurrency) : "-"}</TableCell>
                  <TableCell>{course.mode ?? "-"}</TableCell>
                  <TableCell>{course.status ?? "-"}</TableCell>
                  <TableCell>{new Date(course.created_at).toLocaleDateString()}</TableCell>
                  <TableCell className="space-x-3 text-right">
                    <Link href={`/coaching-catalog/courses/${course.id}/edit`} className="text-primary hover:underline">{t("edit")}</Link>
                    {canSendMessages && (
                      <button type="button" onClick={() => setRemainingId(course.id)} className="text-destructive hover:underline">{t("delete")}</button>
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
        title={t("deleteCourseConfirm")}
        description={t("deleteCourseHint")}
        confirmLabel={t("delete")}
        cancelLabel={t("cancel")}
        pending={removing}
        onConfirm={() => void handleDelete()}
        onCancel={() => setRemainingId(null)}
      />
    </div>
  );
}
