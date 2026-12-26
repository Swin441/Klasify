"use client";
import { apiFetch } from "@/lib/api-client";

import { useState, useEffect } from "react";
import { useRouter, useParams } from "next/navigation";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";

interface Exam { id: string; name: string; }
interface Course {
  id: string; name: string;
  exam_id?: string | null;
  description?: string | null;
  duration_weeks?: number | null;
  fee?: number | null;
  mode?: string | null;
  status?: string | null;
}

export default function EditCoursePage() {
  const t = useTranslations("CoachingCatalog");
  const router = useRouter();
  const { id } = useParams() as { id: string };
  const { canSendMessages } = useAuth();

  const [course, setCourse] = useState<Course | null>(null);
  const [exams, setExams] = useState<Exam[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedExam, setSelectedExam] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [durationWeeks, setDurationWeeks] = useState("");
  const [fee, setFee] = useState("");
  const [mode, setMode] = useState("");
  const [status, setStatus] = useState("");

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const [courseResp, examsResp] = await Promise.all([
          fetch(`/api/courses/${id}`),
          fetch("/api/exams?is_active=true"),
        ]);
        if (!courseResp.ok) throw new Error((await courseResp.json()).error ?? `HTTP ${courseResp.status}`);
        if (!examsResp.ok) throw new Error(t("loadErrorExams"));
        const courseData = await courseResp.json();
        const examsData = await examsResp.json();
        const c = courseData?.course;
        setCourse(c);
        setExams(examsData?.exams ?? []);
        setName(c?.name ?? "");
        setSelectedExam(c?.exam_id ?? "");
        setDescription(c?.description ?? "");
        setDurationWeeks(c?.duration_weeks ? String(c.duration_weeks) : "");
        setFee(c?.fee != null ? String(c.fee) : "");
        setMode(c?.mode ?? "");
        setStatus(c?.status ?? "");
      } catch (e) {
        setError(e instanceof Error ? e.message : t("loadErrorCourses"));
      } finally {
        setLoading(false);
      }
    };
    void load();
  }, [id, t]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSendMessages || !course) return;
    setSubmitting(true);
    setError(null);
    try {
      const resp = await apiFetch(`/api/courses/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          exam_id: selectedExam || undefined,
          description: description.trim() || undefined,
          duration_weeks: durationWeeks ? Number(durationWeeks) : undefined,
          fee: fee ? Number(fee) : undefined,
          mode: mode || undefined,
          status: status || undefined,
        }),
      });
      if (!resp.ok) throw new Error((await resp.json()).error ?? `HTTP ${resp.status}`);
      void resp.json();
      toast.success(t("courseUpdated"));
      router.push("/coaching-catalog/courses");
    } catch (e) {
      const msg = e instanceof Error ? e.message : t("updateError");
      setError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <p className="text-muted-foreground">{t("loadingCourses")}</p>;
  if (error) {
    return (
      <div className="space-y-2">
        <p className="text-destructive">{error}</p>
        <Button variant="outline" size="sm" onClick={() => window.location.reload()}>{t("retry")}</Button>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-lg space-y-6">
      <h1 className="text-2xl font-bold text-foreground">{t("editCourse")}</h1>
      <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-border bg-card p-5">
        <div className="space-y-1.5">
          <Label htmlFor="name">{t("name")}</Label>
          <Input id="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="exam_id">{t("optionalExam")}</Label>
          <Select name="exam_id" value={selectedExam} onValueChange={(v) => setSelectedExam(v ?? "")} disabled={!canSendMessages}>
            <SelectTrigger><SelectValue placeholder={t("selectExam")} /></SelectTrigger>
            <SelectContent>
              {exams.map((exam) => (
                <SelectItem key={exam.id} value={exam.id}>{exam.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{t("examOptionalHint")}</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="description">{t("description")}</Label>
          <Textarea id="description" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={500} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="duration_weeks">{t("duration")}</Label>
          <Input id="duration_weeks" type="number" min={1} value={durationWeeks} onChange={(e) => setDurationWeeks(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="fee">{t("fee")}</Label>
          <Input id="fee" type="number" min={0} step={0.01} value={fee} onChange={(e) => setFee(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="mode">{t("mode")}</Label>
          <Select name="mode" value={mode} onValueChange={(v) => setMode(v ?? "")} disabled={!canSendMessages}>
            <SelectTrigger><SelectValue placeholder={t("selectMode")} /></SelectTrigger>
            <SelectContent>
              <SelectItem value="offline">{t("offline")}</SelectItem>
              <SelectItem value="online">{t("online")}</SelectItem>
              <SelectItem value="hybrid">{t("hybrid")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="status">{t("status")}</Label>
          <Select name="status" value={status} onValueChange={(v) => setStatus(v ?? "")} disabled={!canSendMessages}>
            <SelectTrigger><SelectValue placeholder={t("selectStatus")} /></SelectTrigger>
            <SelectContent>
              <SelectItem value="active">{t("active")}</SelectItem>
              <SelectItem value="inactive">{t("inactive")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <div className="flex gap-2 pt-2">
          <Button type="submit" disabled={submitting || !canSendMessages}>{submitting ? t("saving") : t("save")}</Button>
          <Button type="button" variant="outline" onClick={() => router.push("/coaching-catalog/courses")} disabled={submitting}>{t("cancel")}</Button>
        </div>
      </form>
    </div>
  );
}
