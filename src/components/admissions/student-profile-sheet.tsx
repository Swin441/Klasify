'use client';
import { apiFetch } from "@/lib/api-client";

// Student Profile sheet — view/create/update through the existing
// GET/PATCH /api/admissions/[id]/student-profile endpoints.
//
// PATCH is an UPSERT on (account_id, admission_id), so a missing
// profile is created by the very first save — no separate create API.
// Field bounds mirror validation.ts via the shared GRADUATION_YEAR_*
// constants from deals/validation.

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { UserRound } from 'lucide-react';
import type { StudentProfileRow } from '@/lib/admissions/service';
import {
  GRADUATION_YEAR_MAX,
  GRADUATION_YEAR_MIN,
} from '@/lib/deals/validation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

interface StudentProfileSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The admission whose profile is managed. */
  admissionId: string | null;
  canEdit: boolean;
  /** Receives the saved profile after a successful save. */
  onSaved: (profile: StudentProfileRow) => void;
}

interface ProfileFormState {
  guardian_name: string;
  guardian_phone: string;
  education: string;
  graduation_year: string;
}

const EMPTY_FORM: ProfileFormState = {
  guardian_name: '',
  guardian_phone: '',
  education: '',
  graduation_year: '',
};

function toForm(profile: StudentProfileRow | null): ProfileFormState {
  if (!profile) return EMPTY_FORM;
  return {
    guardian_name: profile.guardian_name ?? '',
    guardian_phone: profile.guardian_phone ?? '',
    education: profile.education ?? '',
    graduation_year:
      profile.graduation_year == null ? '' : String(profile.graduation_year),
  };
}


export function StudentProfileSheet({
  open,
  onOpenChange,
  admissionId,
  canEdit,
  onSaved,
}: StudentProfileSheetProps) {
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [profile, setProfile] = useState<StudentProfileRow | null>(null);
  const [form, setForm] = useState<ProfileFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  // Load the current profile whenever the sheet opens for an admission.
  useEffect(() => {
    if (!open || !admissionId) {
      setProfile(null);
      setForm(EMPTY_FORM);
      setLoadError(null);
      setServerError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    (async () => {
      try {
        const resp = await fetch(
          `/api/admissions/${admissionId}/student-profile`,
        );
        const body = await resp.json().catch(() => null);
        if (!resp.ok) {
          throw new Error(
            body?.error ?? `Could not load the profile (HTTP ${resp.status})`,
          );
        }
        if (!cancelled) {
          const loaded = (body?.studentProfile ?? null) as StudentProfileRow | null;
          setProfile(loaded);
          setForm(toForm(loaded));
        }
      } catch (error) {
        if (!cancelled) {
          setLoadError(
            error instanceof Error ? error.message : 'Could not load the profile',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, admissionId]);

  function updateField<K extends keyof ProfileFormState>(
    key: K,
    value: ProfileFormState[K],
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function handleSave() {
    if (!admissionId || saving) return;
    const yearText = form.graduation_year.trim();
    if (yearText) {
      const year = Number(yearText);
      if (
        !Number.isInteger(year) ||
        year < GRADUATION_YEAR_MIN ||
        year > GRADUATION_YEAR_MAX
      ) {
        setServerError(
          `Graduation year must be a whole number between ${GRADUATION_YEAR_MIN} and ${GRADUATION_YEAR_MAX}`,
        );
        return;
      }
    }
    setSaving(true);
    setServerError(null);
    try {
      // PATCH is an upsert on (account_id, admission_id): a first save
      // creates the profile, later saves update it. Omitted graduation
      // year keeps its stored value instead of clearing it.
      const resp = await apiFetch(
        `/api/admissions/${admissionId}/student-profile`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            guardian_name: form.guardian_name,
            guardian_phone: form.guardian_phone,
            education: form.education,
            ...(yearText ? { graduation_year: yearText } : {}),
          }),
        },
      );
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(
          body?.error ?? `Could not save the profile (HTTP ${resp.status})`,
        );
      }
      toast.success('Student profile saved');
      onSaved(body.studentProfile as StudentProfileRow);
      onOpenChange(false);
    } catch (error) {
      setServerError(
        error instanceof Error ? error.message : 'Could not save the profile',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="sm:max-w-md" aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <UserRound className="size-4 text-primary" />
            Student profile
          </SheetTitle>
          <p className="text-sm text-muted-foreground">
            Guardian and background details for this admission.
          </p>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : loadError ? (
            <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
              {loadError}
            </p>
          ) : (
            <>
              {!profile && !saving ? (
                <p className="rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
                  No student profile yet — fill in any detail below and save to
                  create it. Fields are optional; add what you know now.
                </p>
              ) : null}

              <div className="grid gap-2">
                <Label htmlFor="profile-guardian-name">Guardian name</Label>
                <Input
                  id="profile-guardian-name"
                  placeholder="e.g. Rajesh Sharma"
                  maxLength={200}
                  value={form.guardian_name}
                  disabled={!canEdit || saving}
                  onChange={(event) =>
                    updateField('guardian_name', event.target.value)
                  }
                />
              </div>

              <div className="grid gap-2">
                <Label htmlFor="profile-guardian-phone">Guardian phone</Label>
                <Input
                  id="profile-guardian-phone"
                  type="tel"
                  placeholder="+91 …"
                  maxLength={50}
                  value={form.guardian_phone}
                  disabled={!canEdit || saving}
                  onChange={(event) =>
                    updateField('guardian_phone', event.target.value)
                  }
                />
              </div>

              <div className="grid gap-2">
                <Label htmlFor="profile-education">Education</Label>
                <Input
                  id="profile-education"
                  placeholder="e.g. B.Sc final year"
                  maxLength={200}
                  value={form.education}
                  disabled={!canEdit || saving}
                  onChange={(event) =>
                    updateField('education', event.target.value)
                  }
                />
              </div>

              <div className="grid gap-2">
                <Label htmlFor="profile-year">Graduation year</Label>
                <Input
                  id="profile-year"
                  type="number"
                  inputMode="numeric"
                  placeholder={`${GRADUATION_YEAR_MIN}–${GRADUATION_YEAR_MAX}`}
                  min={GRADUATION_YEAR_MIN}
                  max={GRADUATION_YEAR_MAX}
                  value={form.graduation_year}
                  disabled={!canEdit || saving}
                  onChange={(event) =>
                    updateField('graduation_year', event.target.value)
                  }
                />
              </div>

              {serverError ? (
                <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                  {serverError}
                </p>
              ) : null}

              <div className="mt-auto flex gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  className="flex-1"
                  onClick={() => onOpenChange(false)}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  className="flex-1"
                  onClick={() => void handleSave()}
                  disabled={!canEdit || saving || loading}
                >
                  {saving ? 'Saving…' : 'Save profile'}
                </Button>
              </div>

              {!canEdit ? (
                <p className="text-center text-xs text-muted-foreground">
                  Your role is read-only.
                </p>
              ) : null}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
