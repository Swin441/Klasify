'use client';
import { apiFetch } from "@/lib/api-client";

// ============================================================
// StudentCommunicationsDrawer - right-side sheet with one student's
// WhatsApp history and a focused send composer (Phase 9).
//
// Data comes exclusively from the account-scoped endpoints
//   GET  /api/students/[admissionId]/communications (history)
//   POST /api/students/[admissionId]/communications (send)
// Ownership is enforced server-side; a foreign or unknown admission
// yields 404 and renders as a plain error state here.
//
// Sending delegates to the SAME infrastructure as the inbox: the
// route find-or-creates the contact's conversation server-side and
// hands off to sendMessageToConversation — no parallel message path
// here. The POST response carries a fresh authoritative snapshot
// which replaces the rendered list (no optimistic bubbles), and
// templates are picked with the existing RLS-scoped TemplatePicker.
//
// State resets whenever the open flag or selected student changes;
// a request ref guards against out-of-order responses.
// ============================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LayoutTemplate,
  Loader2,
  MessageSquare,
  RotateCcw,
  SearchX,
  Send,
  TriangleAlert,
} from 'lucide-react';
import { toast } from 'sonner';

import type { AdmissionDetailRow } from '@/lib/admissions/service';
import type {
  StudentCommunicationsSnapshot,
} from '@/lib/communications/service';
import { TEXT_MESSAGE_MAX } from '@/lib/communications/validation';
import {
  directionLabel,
  formatMessageTimestamp,
  messageDirection,
  previewTextFor,
  sortMessagesForDisplay,
  statusBadgeClass,
  statusLabel,
} from '@/lib/communications/ui';
import { TemplatePicker } from '@/components/inbox/template-picker';
import type { TemplateSendValues } from '@/components/inbox/template-picker';
import type { MessageTemplate } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

interface StudentCommunicationsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The admission whose thread should be shown; null renders nothing. */
  admission: AdmissionDetailRow | null;
  /** False hides the composer (viewer roles still see history). */
  canEdit: boolean;
}

export function StudentCommunicationsDrawer({
  open,
  onOpenChange,
  admission,
  canEdit,
}: StudentCommunicationsDrawerProps) {
  const admissionId = admission?.id ?? null;
  const [snapshot, setSnapshot] =
    useState<StudentCommunicationsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  // Guards against out-of-order responses when switching students fast.
  const requestRef = useRef(0);

  // Composer state.
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const loadHistory = useCallback(async () => {
    if (!admissionId) return;
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const resp = await apiFetch(
        `/api/students/${encodeURIComponent(admissionId)}/communications`,
      );
      const body = (await resp.json().catch(() => null)) as
        | { snapshot?: StudentCommunicationsSnapshot; error?: string }
        | null;
      if (requestRef.current !== requestId) return;
      if (!resp.ok || !body?.snapshot) {
        throw new Error(
          body?.error ?? `Could not load messages (HTTP ${resp.status})`,
        );
      }
      setSnapshot(body.snapshot);
      setError(null);
    } catch (err) {
      if (requestRef.current !== requestId) return;
      setError(
        err instanceof Error ? err.message : 'Could not load messages',
      );
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [admissionId]);

  useEffect(() => {
    setSnapshot(null);
    setError(null);
    setText('');
    setPickerOpen(false);
    if (!open || !admissionId) {
      setLoading(false);
      return;
    }
    void loadHistory();
  }, [open, admissionId, retryNonce, loadHistory]);

  /**
   * Shared POST for both modes. Returns true when the send succeeded;
   * on success the authoritative snapshot from the response replaces
   * the rendered list, so the just-sent message appears immediately.
   * The `sending` flag doubles as a duplicate-submit guard across
   * BOTH entry points (text and template).
   */
  async function postMessage(
    payload: Record<string, unknown>,
  ): Promise<boolean> {
    if (!admissionId || sending) return false;
    setSending(true);
    try {
      const resp = await apiFetch(
        `/api/students/${encodeURIComponent(admissionId)}/communications`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const body = (await resp.json().catch(() => null)) as
        | {
            success?: boolean;
            snapshot?: StudentCommunicationsSnapshot;
            error?: string;
          }
        | null;
      if (!resp.ok || !body?.success || !body.snapshot) {
        throw new Error(body?.error ?? `Could not send (HTTP ${resp.status})`);
      }
      setSnapshot(body.snapshot);
      return true;
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Could not send the message',
      );
      return false;
    } finally {
      setSending(false);
    }
  }

  async function handleSendText() {
    const trimmed = text.trim();
    if (!trimmed) return;
    const okSent = await postMessage({ mode: 'text', text: trimmed });
    if (okSent) {
      setText('');
      toast.success('Message sent');
    }
  }

  async function handleSendTemplate(
    template: MessageTemplate,
    values: TemplateSendValues,
  ) {
    const okSent = await postMessage({
      mode: 'template',
      template_name: template.name,
      template_language: template.language,
      // Mirrors the inbox / contact-detail payload exactly so the
      // send core resolves headers + buttons identically.
      template_message_params: {
        body: values.body,
        headerText: values.headerText,
        buttonParams: values.buttonParams,
      },
    });
    if (okSent) {
      toast.success(`Template "${template.name}" sent`);
    }
  }

  const contact = snapshot?.contact ?? null;
  const displayName =
    admission?.contact?.name || contact?.name || contact?.phone || 'Student';
  const displayMessages = sortMessagesForDisplay(snapshot?.messages ?? []);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <MessageSquare className="size-4 text-primary" />
            Messages
          </SheetTitle>
          <p className="text-sm text-muted-foreground">
            {displayName}
            {contact?.phone ? ` · ${contact.phone}` : ''}
          </p>
          {snapshot?.batchName || snapshot?.courseName ? (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {snapshot?.batchName ? (
                <Badge variant="outline" className="text-[11px]">
                  {snapshot.batchName}
                </Badge>
              ) : null}
              {snapshot?.courseName ? (
                <Badge variant="outline" className="text-[11px]">
                  {snapshot.courseName}
                </Badge>
              ) : null}
            </div>
          ) : null}
        </SheetHeader>

        {/* History */}
        <div className="min-h-0 flex-1">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-5 animate-spin" />
              Loading messages…
            </div>
          ) : error ? (
            <div className="flex flex-col items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/5 p-3 sm:flex-row sm:items-center">
              <TriangleAlert className="size-5 shrink-0 text-red-500" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-red-600 dark:text-red-400">
                  Could not load messages
                </p>
                <p className="mt-0.5 break-words text-xs text-muted-foreground">
                  {error}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRetryNonce((n) => n + 1)}
              >
                <RotateCcw className="mr-1.5 size-4" />
                Retry
              </Button>
            </div>
          ) : displayMessages.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center">
              <SearchX className="mx-auto size-6 text-muted-foreground" />
              <p className="mt-2 text-sm font-medium text-foreground">
                No messages yet
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                WhatsApp history with this student will appear here.
              </p>
            </div>
          ) : (
            <MessageList messages={displayMessages} />
          )}
        </div>

        {/* Composer */}
        {canEdit ? (
          <div className="shrink-0 space-y-2 border-t border-border pt-3">
            <Textarea
              value={text}
              onChange={(event) => setText(event.target.value)}
              rows={3}
              maxLength={TEXT_MESSAGE_MAX}
              placeholder={`Message ${displayName}…`}
              disabled={sending}
              className="resize-none text-sm"
            />
            <div className="flex items-center gap-2">
              <span className="text-[11px] tabular-nums text-muted-foreground">
                {text.length}/{TEXT_MESSAGE_MAX}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={sending}
                onClick={() => setPickerOpen(true)}
              >
                <LayoutTemplate className="mr-1.5 size-4" />
                Template
              </Button>
              <Button
                type="button"
                size="sm"
                className="ml-auto"
                disabled={sending || text.trim().length === 0}
                onClick={() => void handleSendText()}
              >
                {sending ? (
                  <Loader2 className="mr-1.5 size-4 animate-spin" />
                ) : (
                  <Send className="mr-1.5 size-4" />
                )}
                Send
              </Button>
            </div>
          </div>
        ) : (
          <p className="shrink-0 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            Your role is read-only — you can review history but not send
            messages.
          </p>
        )}
      </SheetContent>

      {/* Template picker — mounted outside the scroll area so it stacks. */}
      <TemplatePicker
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onSelect={(template, values) =>
          void handleSendTemplate(template, values)
        }
      />
    </Sheet>
  );
}

// ------------------------------------------------------------
// Message bubbles — inbound (student) left/muted, outbound (you)
// right/primary-tinted, with template + status + timestamp meta.
// ------------------------------------------------------------

function MessageList({
  messages,
}: {
  messages: StudentCommunicationsSnapshot['messages'];
}) {
  return (
    <div className="flex flex-col gap-3">
      {messages.map((message) => {
        const direction = messageDirection(message.senderType);
        const outbound = direction === 'outbound';
        return (
          <div
            key={message.id}
            className={`flex flex-col ${
              outbound ? 'items-end' : 'items-start'
            }`}
          >
            <div
              className={`max-w-[85%] whitespace-pre-wrap break-words rounded-xl border px-3 py-2 text-sm ${
                outbound
                  ? 'border-primary/30 bg-primary/10'
                  : 'border-border bg-muted/60'
              }`}
            >
              {previewTextFor(message)}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <span>{directionLabel(direction)}</span>
              {message.templateName ? (
                <Badge variant="outline" className="gap-0.5 px-1 py-0 text-[10px]">
                  <LayoutTemplate className="size-3" />
                  {message.templateName}
                </Badge>
              ) : null}
              <span>{formatMessageTimestamp(message.createdAt)}</span>
              {outbound ? (
                <Badge
                  variant="outline"
                  className={`px-1 py-0 text-[10px] ${statusBadgeClass(
                    message.status,
                  )}`}
                >
                  {statusLabel(message.status)}
                </Badge>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
