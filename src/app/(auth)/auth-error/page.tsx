"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { MessageSquare, AlertTriangle } from "lucide-react";

// `useSearchParams` opts the component out of static prerendering
// unless wrapped in Suspense — same pattern as /signup.
export default function AuthErrorPage() {
  return (
    <Suspense fallback={null}>
      <AuthErrorPageInner />
    </Suspense>
  );
}

function AuthErrorPageInner() {
  const searchParams = useSearchParams();
  const expired = searchParams.get("reason") === "expired";

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            <AlertTriangle className="h-6 w-6 text-primary" />
          </div>
          <CardTitle className="text-xl text-foreground">
            {expired ? "Link expired" : "Invalid link"}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {expired
              ? "This authentication link has expired or was already used. Confirmation and password-reset links are only valid for a limited time."
              : "This authentication link is invalid. It may have been mistyped or already used."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-2">
            <Link href="/login">
              <Button className="h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90">
                Back to sign in
              </Button>
            </Link>
            <Link href="/forgot-password">
              <Button
                variant="outline"
                className="w-full border-border text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                Send a new password reset link
              </Button>
            </Link>
            <Link
              href="/signup"
              className="mt-1 flex items-center justify-center gap-2 text-sm text-muted-foreground hover:text-foreground"
            >
              <MessageSquare className="h-4 w-4" />
              Create a new account
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}