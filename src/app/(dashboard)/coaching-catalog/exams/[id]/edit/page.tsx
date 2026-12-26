"use client";
import { apiFetch } from "@/lib/api-client";

import { useState, useEffect } from "react";
import { useRouter, useParams } from "next/navigation";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface ExamForm {
  name: string;
  category?: string | null;
  is_active: boolean;
}

export default function EditExamPage() {
  const t = useTranslations("CoachingCatalog");
  const router = useRouter();
  const { id } = useParams() as { id: string };
  const { canSendMessages } = useAuth();

  const [exam, setExam] = useState<ExamForm | null>(null);
  const [isActive, setIsActive] = useState(true);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const resp = await fetch(`/api/exams/${id}`);
        if (!resp.ok) {
          const body = await resp.json();
          throw new Error(body?.error ?? `HTTP ${resp.status}`);
        }
        const data = await resp.json();
        setExam(data?.exam);
        setIsActive(data?.exam?.is_active ?? true);
      } catch (e) {
        setError(e instanceof Error ? e.message : t("loadErrorExams"));
      } finally {
        setLoading(false);
      }
    };
    void load();
  }, [id, t]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSendMessages || !exam) return;
    setSubmitting(true);
    setError(null);
    try {
      const form = e.target as HTMLFormElement;
      const payload = {
        name: (form.elements.namedItem("name") as HTMLInputElement).value.trim(),
        category:
          (form.elements.namedItem("category") as HTMLInputElement).value.trim() ||
          undefined,
        is_active: isActive,
      };
      const resp = await apiFetch(`/api/exams/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        const body = await resp.json();
        throw new Error(body?.error ?? `HTTP ${resp.status}`);
      }
      void resp.json();
      toast.success(t("examUpdated"));
      router.push("/coaching-catalog/exams");
    } catch (e) {
      const msg = e instanceof Error ? e.message : t("updateError");
      setError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <p className="text-muted-foreground">{t("loadingExam")}</p>;
  }

  if (error) {
    return (
      <div className="space-y-2">
        <p className="text-destructive">{error}</p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => window.location.reload()}
        >
          {t("retry")}
        </Button>
      </div>
    );
  }

  if (!exam) return null;

  return (
    <div className="mx-auto w-full max-w-md space-y-6">
      <h1 className="text-2xl font-bold text-foreground">{t("editExam")}</h1>
      <form
        onSubmit={handleSubmit}
        className="space-y-4 rounded-xl border border-border bg-card p-5"
      >
        <div className="space-y-1.5">
          <Label htmlFor="name">{t("name")}</Label>
          <Input
            id="name"
            name="name"
            defaultValue={exam.name}
            required
            maxLength={100}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="category">{t("category")}</Label>
          <Input
            id="category"
            name="category"
            defaultValue={exam.category ?? ""}
            maxLength={100}
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <Checkbox
            checked={isActive}
            onCheckedChange={(v) => setIsActive(v === true)}
          />
          {t("active")}
        </label>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <div className="flex gap-2 pt-2">
          <Button type="submit" disabled={submitting || !canSendMessages}>
            {submitting ? t("saving") : t("save")}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => router.push("/coaching-catalog/exams")}
            disabled={submitting}
          >
            {t("cancel")}
          </Button>
        </div>
      </form>
    </div>
  );
}
