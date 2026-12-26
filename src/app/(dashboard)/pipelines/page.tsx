"use client";

// Pipelines page hidden — redirect to dashboard

import { useRouter } from "next/navigation";

export default function PipelinesPage() {
  const router = useRouter();
  router.replace("/dashboard");
}
