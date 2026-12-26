"use client";
import { apiFetch } from "@/lib/api-client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function NewExamPage() {
  const t = useTranslations("CoachingCatalog");
  const router = useRouter();
  const { canSendMessages } = useAuth();
  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSendMessages) return;
    setSubmitting(true);
    setError(null);
    try {
      const resp = await apiFetch("/api/exams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          category: category.trim() || undefined,
          is_active: isActive,
        }),
      });
      if (!resp.ok) {
        const body = await resp.json();
        throw new Error(body?.error ?? `HTTP ${resp.status}`);
      }
      toast.success(t("examCreated"));
      router.push("/coaching-catalog/exams");
    } catch (e) {
      setError(e instanceof Error ? e.message : t("loadErrorExams"));
      toast.error(e instanceof Error ? e.message : t("loadErrorExams"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-md space-y-6">
      <h1 className="text-2xl font-bold text-foreground">{t("createExam")}</h1>
      <form
        onSubmit={handleSubmit}
        className="space-y-4 rounded-xl border border-border bg-card p-5"
      >
        <div className="space-y-1.5">
          <Label htmlFor="name">{t("name")}</Label>
          <Input
            id="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={100}
            placeholder="APSC"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="category">{t("category")}</Label>
          <Input
            id="category"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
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
            {t("create")}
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