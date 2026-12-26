"use client";
import { apiFetch } from "@/lib/api-client";

import { useState, useEffect } from "react";
import { useRouter, useParams } from "next/navigation";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";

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

export default function EditBatchPage() {
  const t = useTranslations("CoachingCatalog");
  const router = useRouter();
  const { id } = useParams() as { id: string };
  const { canSendMessages } = useAuth();

  const [batch, setBatch] = useState<Batch | null>(null);
  const [exams, setExams] = useState<Exam[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedExam, setSelectedExam] = useState("");
  const [selectedCourse, setSelectedCourse] = useState("");
  const [name, setName] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [classTiming, setClassTiming] = useState("");
  const [mode, setMode] = useState("");
  const [capacity, setCapacity] = useState("");
  const [fee, setFee] = useState("");
  const [status, setStatus] = useState("");

  useEffect(() => {
    const loadExams = async () => {
      try {
        const resp = await fetch("/api/exams?is_active=true");
        if (!resp.ok) throw new Error(t("loadErrorExams"));
        const data = await resp.json();
        setExams(data?.exams ?? []);
      } catch (e) {
        setError(e instanceof Error ? e.message : t("loadErrorExams"));
      }
    };
    void loadExams();
  }, [t]);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const resp = await fetch(`/api/batches/${id}`);
        if (!resp.ok) throw new Error((await resp.json()).error ?? `HTTP ${resp.status}`);
        const b: Batch = (await resp.json())?.batch;
        setBatch(b);
        setName(b?.name ?? "");
        setSelectedCourse(b?.course_id ?? "");
        setStartDate(b?.start_date ?? "");
        setEndDate(b?.end_date ?? "");
        setClassTiming(b?.class_timing ?? "");
        setMode(b?.mode ?? "");
        setCapacity(b?.capacity != null ? String(b.capacity) : "");
        setFee(b?.fee != null ? String(b.fee) : "");
        setStatus(b?.status ?? "");
      } catch (e) {
        setError(e instanceof Error ? e.message : t("loadErrorBatches"));
      } finally {
        setLoading(false);
      }
    };
    void load();
  }, [id, t]);

  // All account courses, used both to resolve the current course's parent
  // exam and to offer alternatives when re-parenting the batch.
  useEffect(() => {
    const loadCourses = async () => {
      try {
        const resp = await fetch("/api/courses");
        if (!resp.ok) throw new Error(t("loadErrorCourses"));
        const data = await resp.json();
        const all: Course[] = data?.courses ?? [];
        setCourses(all);
        const currentCourse = all.find((c) => c.id === selectedCourse || c.id === batch?.course_id);
        const parentExamId = currentCourse?.exam?.id;
        if (parentExamId && !selectedExam) setSelectedExam(parentExamId);
      } catch (e) {
        setError(e instanceof Error ? e.message : t("loadErrorCourses"));
      }
    };
    void loadCourses();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once after batch loads
  }, [batch?.id]);

  // Filter course options to the selected exam so an inconsistent
  // Exam→Course pairing can never be submitted.
  const filteredCourses = selectedExam
    ? courses.filter((c) => c.exam?.id === selectedExam)
    : courses;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSendMessages || !batch) return;
    if (!selectedCourse) {
      toast.error(t("courseRequired"));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const resp = await apiFetch(`/api/batches/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          course_id: selectedCourse,
          start_date: startDate || undefined,
          end_date: endDate || undefined,
          class_timing: classTiming.trim() || undefined,
          mode: mode || undefined,
          capacity: capacity ? Number(capacity) : undefined,
          fee: fee ? Number(fee) : undefined,
          status: status || undefined,
        }),
      });
      if (!resp.ok) throw new Error((await resp.json()).error ?? `HTTP ${resp.status}`);
      void resp.json();
      toast.success(t("batchUpdated"));
      router.push("/coaching-catalog/batches");
    } catch (e) {
      const msg = e instanceof Error ? e.message : t("updateError");
      setError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <p className="text-muted-foreground">{t("loadingBatches")}</p>;
  if (error && !batch) {
    return (
      <div className="space-y-2">
        <p className="text-destructive">{error}</p>
        <Button variant="outline" size="sm" onClick={() => window.location.reload()}>{t("retry")}</Button>
      </div>
    );
  }
  if (!batch) return null;

  return (
    <div className="mx-auto w-full max-w-lg space-y-6">
      <h1 className="text-2xl font-bold text-foreground">{t("editBatch")}</h1>
      <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-border bg-card p-5">
        <div className="space-y-1.5">
          <Label htmlFor="name">{t("name")}</Label>
          <Input id="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="exam">{t("optionalExam")}</Label>
          <Select name="exam" value={selectedExam} onValueChange={(v) => { setSelectedExam(v ?? ""); setSelectedCourse(""); }} disabled={!canSendMessages}>
            <SelectTrigger><SelectValue placeholder={t("selectExam")} /></SelectTrigger>
            <SelectContent>
              {exams.map((exam) => (
                <SelectItem key={exam.id} value={exam.id}>{exam.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{t("examFilterHint")}</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="course_id">{t("course")}</Label>
          <Select name="course_id" value={selectedCourse} onValueChange={(v) => setSelectedCourse(v ?? "")} disabled={!canSendMessages} required>
            <SelectTrigger><SelectValue placeholder={t("selectCourse")} /></SelectTrigger>
            <SelectContent>
              {filteredCourses.length === 0 ? (
                <SelectItem value="" disabled>{t("noCoursesForExam")}</SelectItem>
              ) : (
                filteredCourses.map((course) => (
                  <SelectItem key={course.id} value={course.id}>{course.name}</SelectItem>
                ))
              )}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="start_date">{t("startDate")}</Label>
          <Input id="start_date" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="end_date">{t("endDate")}</Label>
          <Input id="end_date" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="class_timing">{t("classTiming")}</Label>
          <Input id="class_timing" value={classTiming} onChange={(e) => setClassTiming(e.target.value)} maxLength={200} />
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
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="capacity">{t("capacity")}</Label>
            <Input id="capacity" type="number" min={0} value={capacity} onChange={(e) => setCapacity(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fee">{t("fee")}</Label>
            <Input id="fee" type="number" min={0} step={0.01} value={fee} onChange={(e) => setFee(e.target.value)} />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="status">{t("status")}</Label>
          <Select name="status" value={status} onValueChange={(v) => setStatus(v ?? "")} disabled={!canSendMessages}>
            <SelectTrigger><SelectValue placeholder={t("selectStatus")} /></SelectTrigger>
            <SelectContent>
              <SelectItem value="active">{t("active")}</SelectItem>
              <SelectItem value="inactive">{t("inactive")}</SelectItem>
              <SelectItem value="full">{t("full")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {error && batch ? <p className="text-sm text-destructive">{error}</p> : null}
        <div className="flex gap-2 pt-2">
          <Button type="submit" disabled={submitting || !canSendMessages || !selectedCourse}>{submitting ? t("saving") : t("save")}</Button>
          <Button type="button" variant="outline" onClick={() => router.push("/coaching-catalog/batches")} disabled={submitting}>{t("cancel")}</Button>
        </div>
      </form>
    </div>
  );
}
