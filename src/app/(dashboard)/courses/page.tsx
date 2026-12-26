"use client";

// Courses page hidden — 404 redirect to dashboard

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

export default function CoursesPage() {
  const router = useRouter();
  const t = useTranslations("CoachingCatalog");
  void t; // suppress unused import warning
  router.replace("/dashboard");
}
