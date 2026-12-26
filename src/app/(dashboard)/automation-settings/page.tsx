'use client';
import { apiFetch } from "@/lib/api-client";

// ============================================================
// Automation settings (/automation-settings) - Phase 10.
//
// One clean card per automation rule: enable/disable toggle, the
// trigger description, the threshold where the rule supports one
// (low attendance % / installment days-before-due) and an optional
// WhatsApp template selector (approved templates only, fetched under
// RLS exactly like the inbox template picker). No drag-and-drop, no
// workflow canvas - the fixed smart-followups vocabulary.
//
// Writes go through PATCH /api/automation-rules/[id] ('agent' role);
// viewers get a read-only view.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Loader2,
  RotateCcw,
  Save,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import type { AutomationRuleRow } from '@/lib/smart-followups/service';
import { describeTrigger, triggerLabel } from '@/lib/smart-followups/ui';
import { usesThreshold } from '@/lib/smart-followups/validation';
import { useAuth } from '@/hooks/use-auth';
import { createClient } from '@/lib/supabase/client';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

interface TemplateOption {
  id: string;
  name: string;
}

/** Local editable state per rule card. */
interface RuleDraft {
  enabled: boolean;
  threshold: string;
  templateId: string; // '' = no template
}

/**
 * Draft fallback for the threshold input when a rule's stored value is
 * NULL (mirrors each rule's seeded default so the card never shows an
 * empty or misleading number).
 */
const DEFAULT_DRAFT_THRESHOLD: Record<string, string> = {
  low_attendance: '75',
  installment_reminder: '3',
};

function draftFromRule(rule: AutomationRuleRow): RuleDraft {
  return {
    enabled: rule.enabled,
    threshold:
      usesThreshold(rule.rule_key) && rule.threshold != null
        ? String(rule.threshold)
        : (DEFAULT_DRAFT_THRESHOLD[rule.rule_key] ?? '75'),
    templateId: rule.template_id ?? '',
  };
}

function draftDirty(rule: AutomationRuleRow, draft: RuleDraft): boolean {
  const base = draftFromRule(rule);
  return (
    draft.enabled !== base.enabled ||
    draft.threshold !== base.threshold ||
    draft.templateId !== base.templateId
  );
}

export default function AutomationSettingsPage() {
  const { canSendMessages } = useAuth();
  const canEdit = canSendMessages;

  const [rules, setRules] = useState<AutomationRuleRow[]>([]);
  const [drafts, setDrafts] = useState<Record<string, RuleDraft>>({});
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  const loadRules = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const resp = await fetch('/api/automation-rules');
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(body?.error ?? `Could not load automations (HTTP ${resp.status})`);
      }
      const list = (body?.rules ?? []) as AutomationRuleRow[];
      setRules(list);
      setDrafts(Object.fromEntries(list.map((r) => [r.id, draftFromRule(r)])));
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : 'Could not load automations',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  // Approved WhatsApp templates, fetched under RLS like the inbox
  // template picker (account-owned; never filtered by user_id).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const supabase = createClient();
        const { data, error } = await supabase
          .from('message_templates')
          .select('id, name')
          .eq('status', 'APPROVED')
          .order('created_at', { ascending: false });
        if (!cancelled && !error) setTemplates((data ?? []) as TemplateOption[]);
      } catch {
        if (!cancelled) setTemplates([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function updateDraft(id: string, patch: Partial<RuleDraft>) {
    setDrafts((prev) => ({
      ...prev,
      [id]: { ...prev[id], ...patch },
    }));
  }

  async function saveRule(rule: AutomationRuleRow) {
    const draft = drafts[rule.id];
    if (!draft) return;
    setSavingId(rule.id);
    try {
      const body: Record<string, unknown> = {
        enabled: draft.enabled,
        template_id: draft.templateId === '' ? null : draft.templateId,
      };
      if (rule.rule_key === 'low_attendance') {
        body['threshold'] =
          draft.threshold.trim() === '' ? null : Number(draft.threshold.trim());
      }
      const resp = await apiFetch(`/api/automation-rules/${rule.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const respBody = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(respBody?.error ?? 'Could not save the automation');
      }
      const updated = respBody?.rule as AutomationRuleRow | undefined;
      setRules((prev) =>
        prev.map((r) => (r.id === rule.id ? (updated ?? r) : r)),
      );
      if (updated) {
        setDrafts((prev) => ({ ...prev, [updated.id]: draftFromRule(updated) }));
      }
      toast.success(`Saved "${triggerLabel(rule.rule_key)}"`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save');
    } finally {
      setSavingId(null);
    }
  }

  const anyDirty = useMemo(
    () =>
      rules.some((rule) => {
        const draft = drafts[rule.id];
        return draft ? draftDirty(rule, draft) : false;
      }),
    [rules, drafts],
  );

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-foreground">
            <Sparkles className="size-6 text-primary" />
            Automation
          </h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Klasify creates a follow-up for your staff when each event
            happens. Optionally attach an approved WhatsApp template.
          </p>
        </div>
        {anyDirty ? (
          <span className="text-xs text-muted-foreground">
            Unsaved changes on this page
          </span>
        ) : null}
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
          <Loader2 className="size-5 animate-spin" />
          Loading automations…
        </div>
      ) : loadError ? (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/5 p-4 sm:flex-row sm:items-center">
          <TriangleAlert className="size-5 shrink-0 text-red-500" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-red-600 dark:text-red-400">
              Could not load automation settings
            </p>
            <p className="mt-0.5 break-words text-xs text-muted-foreground">{loadError}</p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => void loadRules()}>
            <RotateCcw className="size-4" /> Retry
          </Button>
        </div>
      ) : (
        <div className="grid gap-3">
          {rules.map((rule) => {
            const draft = drafts[rule.id];
            if (!draft) return null;
            const dirty = draftDirty(rule, draft);
            const saving = savingId === rule.id;
            return (
              <Card key={rule.id}>
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <CardTitle className="text-base">{triggerLabel(rule.rule_key)}</CardTitle>
                      <CardDescription>{describeTrigger(rule.rule_key)}</CardDescription>
                    </div>
                    <Switch
                      checked={draft.enabled}
                      disabled={!canEdit || saving}
                      onCheckedChange={(checked) =>
                        updateDraft(rule.id, { enabled: checked === true })
                      }
                      aria-label={`Enable ${triggerLabel(rule.rule_key)}`}
                    />
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-end">
                  {usesThreshold(rule.rule_key) ? (
                    <div className="w-full sm:w-40">
                      <Label htmlFor={`threshold-${rule.id}`}>
                        {rule.rule_key === 'installment_reminder'
                          ? 'Days before due'
                          : 'Attendance below (%)'}
                      </Label>
                      <Input
                        id={`threshold-${rule.id}`}
                        type="number"
                        min={1}
                        max={99}
                        value={draft.threshold}
                        disabled={!canEdit || saving}
                        onChange={(e) =>
                          updateDraft(rule.id, { threshold: e.target.value })
                        }
                        className="mt-1.5"
                      />
                    </div>
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <Label>WhatsApp template (optional)</Label>
                    <Select
                      value={draft.templateId === '' ? 'none' : draft.templateId}
                      disabled={!canEdit || saving}
                      onValueChange={(value) =>
                        updateDraft(rule.id, {
                          templateId: value === 'none' ? '' : (value ?? ''),
                        })
                      }
                    >
                      <SelectTrigger className="mt-1.5 w-full">
                        <SelectValue placeholder="No template" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">No template</SelectItem>
                        {templates.map((template) => (
                          <SelectItem key={template.id} value={template.id}>
                            {template.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Approved template. For installment reminders, templates
                      with {'{{1}}'}-{'{{9}}'} variables are supported and filled
                      with installment data.
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canEdit || saving || !dirty}
                    onClick={() => void saveRule(rule)}
                  >
                    {saving ? (
                      <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                    ) : (
                      <Save className="mr-1.5 size-3.5" />
                    )}
                    Save
                  </Button>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
