"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

// Coaching catalog root — redirect straight to the exams list, the natural
// entry point for building an organization's catalog hierarchy
// (Exam → Course → Batch).
export default function CoachingCatalogRootPage() {
  const t = useTranslations("CoachingCatalog");
  const router = useRouter();

  useEffect(() => {
    router.replace("/coaching-catalog/exams");
  }, [router, t]);

  return null;
}
