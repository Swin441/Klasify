"use client";
import { apiFetch } from "@/lib/api-client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";

interface Exam { id: string; name: string; }

export default function NewCoursePage() {
  const t = useTranslations("CoachingCatalog");
  const router = useRouter();
  const { canSendMessages } = useAuth();

  const [exams, setExams] = useState<Exam[]>([]);
  const [loadingExams, setLoadingExams] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedExam, setSelectedExam] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [durationWeeks, setDurationWeeks] = useState("");
  const [fee, setFee] = useState("");
  const [mode, setMode] = useState("");
  const [status, setStatus] = useState("active");

  useEffect(() => {
    const load = async () => {
      setLoadingExams(true);
      try {
        const resp = await fetch("/api/exams?is_active=true");
        if (!resp.ok) throw new Error(t("loadErrorExams"));
        const data = await resp.json();
        setExams(data?.exams ?? []);
      } catch (e) {
        setError(e instanceof Error ? e.message : t("loadErrorExams"));
      } finally {
        setLoadingExams(false);
      }
    };
    void load();
  }, [t]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSendMessages) return;
    setSubmitting(true);
    setError(null);
    try {
      const resp = await apiFetch("/api/courses", {
        method: "POST",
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
      toast.success(t("courseCreated"));
      router.push("/coaching-catalog/courses");
    } catch (e) {
      const msg = e instanceof Error ? e.message : t("createError");
      setError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-lg space-y-6">
      <h1 className="text-2xl font-bold text-foreground">{t("createCourse")}</h1>
      <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-border bg-card p-5">
        <div className="space-y-1.5">
          <Label htmlFor="name">{t("name")}</Label>
          <Input id="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} placeholder={t("namePlaceholder")} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="exam_id">{t("optionalExam")}</Label>
          <Select name="exam_id" value={selectedExam} onValueChange={(v) => setSelectedExam(v ?? "")} disabled={loadingExams || !canSendMessages}>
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
          <Textarea id="description" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={500} placeholder={t("descriptionPlaceholder")} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="duration_weeks">{t("duration")}</Label>
          <Input id="duration_weeks" type="number" min={1} value={durationWeeks} onChange={(e) => setDurationWeeks(e.target.value)} placeholder={t("durationPlaceholder")} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="fee">{t("fee")}</Label>
          <Input id="fee" type="number" min={0} step={0.01} value={fee} onChange={(e) => setFee(e.target.value)} placeholder={t("feePlaceholder")} />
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
          <Button type="submit" disabled={submitting || !canSendMessages}>{submitting ? t("creating") : t("create")}</Button>
          <Button type="button" variant="outline" onClick={() => router.push("/coaching-catalog/courses")} disabled={submitting}>{t("cancel")}</Button>
        </div>
      </form>
    </div>
  );
}
