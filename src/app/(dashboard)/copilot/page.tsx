'use client'
import { apiFetch } from "@/lib/api-client";

import { useState, useRef, useEffect, useCallback } from 'react'
import { Send, Bot, Sparkles, AlertCircle, RefreshCw, ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/dashboard/skeleton'
import type { CopilotResponse, CopilotInsight, CopilotAction } from '@/lib/copilot/types'
import type { AiActionPlanRecord } from '@/lib/ai-actions/types'
import { ActionPlanCard } from '@/components/ai-actions/action-plan-card'
import { useAuth } from '@/hooks/use-auth'

interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  timestamp: number
}

interface ActionPlanRef {
  planId: string
  plan: AiActionPlanRecord
}

const SUGGESTED_QUESTIONS = [
  'How is my institute doing today?',
  'Which students need attention?',
  'Show students with attendance below 75%',
  'Who owes the most fees?',
  'How much fee was collected this month?',
  'Which batch has the lowest attendance?',
  'How did students perform in the latest exam?',
  'Which follow-ups are overdue?',
  'Give me a summary of this institute.',
  'Which students have not attended recently?',
]

const SEVERITY_COLORS: Record<CopilotInsight['severity'], string> = {
  high: 'bg-red-500/10 text-red-400 border-red-500/20',
  medium: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
  low: 'bg-sky-500/10 text-sky-400 border-sky-500/20',
  info: 'bg-slate-500/10 text-slate-400 border-slate-500/20',
}

const ACTION_ICONS: Record<CopilotAction['type'], React.ComponentType<{ className?: string }>> = {
  student: ExternalLink,
  attendance: ExternalLink,
  fees: ExternalLink,
  exams: ExternalLink,
  followups: ExternalLink,
  overview: ExternalLink,
  schedule: ExternalLink,
}

export default function CopilotPage() {
  const { canSendMessages, accountId } = useAuth()
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [lastResponse, setLastResponse] = useState<CopilotResponse | null>(null)
  const [actionPlan, setActionPlan] = useState<ActionPlanRef | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const scrollToBottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => { scrollToBottomRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages, actionPlan])

  useEffect(() => {
    let cancelled = true
    void (async () => {
      try {
        // Cheap configuration probe — GET costs no LLM tokens or quota.
        const res = await fetch('/api/copilot')
        if (!cancelled) {
          if (res.ok) {
            const data = (await res.json().catch(() => null)) as
              | { configured?: boolean }
              | null
            setConfigured(!!data?.configured)
          } else {
            setConfigured(null)
          }
        }
      } catch {
        if (!cancelled) setConfigured(null)
      }
    })()
    return () => { cancelled = false }
  }, [])

  const refreshActionPlan = useCallback(async (planId: string) => {
    if (!accountId) return
    try {
      const res = await fetch(`/api/ai-actions/plans/${planId}`)
      if (!res.ok) return
      const data = (await res.json().catch(() => null)) as
        | { plan?: AiActionPlanRecord }
        | null
      if (data?.plan) {
        setActionPlan({ planId, plan: data.plan })
      }
    } catch {
      // Network errors are silent — the card will refresh on the next user action.
    }
  }, [accountId])

  async function handleApprove(planId: string): Promise<void> {
    const res = await apiFetch(`/api/ai-actions/plans/${planId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(data.error ?? 'Failed to approve plan')
    }
    const data = (await res.json().catch(() => null)) as
      | { plan?: AiActionPlanRecord }
      | null
    if (data?.plan) {
      setActionPlan({ planId, plan: data.plan })
    } else {
      await refreshActionPlan(planId)
    }
  }

  async function handleCancel(planId: string): Promise<void> {
    const res = await apiFetch(`/api/ai-actions/plans/${planId}/cancel`, {
      method: 'POST',
    })
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(data.error ?? 'Failed to cancel plan')
    }
    const data = (await res.json().catch(() => null)) as
      | { plan?: AiActionPlanRecord }
      | null
    if (data?.plan) {
      setActionPlan({ planId, plan: data.plan })
    } else {
      await refreshActionPlan(planId)
    }
  }

  function handleSuggestedClick(question: string) {
    setInput(question)
    textareaRef.current?.focus()
  }

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault()
    const trimmed = input.trim()
    if (!trimmed || isLoading) return

    setIsLoading(true)
    setError(null)
    setActionPlan(null)
    setMessages((prev) => [...prev, { role: 'user', content: trimmed, timestamp: Date.now() }])
    setInput('')

    try {
      const res = await apiFetch('/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: trimmed }),
      })

      if (res.status === 400) {
        const data = await res.json().catch(() => ({}))
        if (data.code === 'ai_not_configured') setConfigured(false)
        throw new Error(data.error || 'Failed to get a response')
      } else if (!res.ok) {
        throw new Error('Failed to get a response')
      }

      const raw = (await res.json().catch(() => null)) as
        | (CopilotResponse & {
            kind?: string
            actionPlan?: { planId: string; plan?: AiActionPlanRecord }
            error?: string
          })
        | null
      const response: CopilotResponse = raw ?? {
        summary: '',
        answer: '',
        insights: [],
        actions: [],
        domains: [],
      }
      setMessages((prev) => [...prev, { role: 'assistant', content: response.answer, timestamp: Date.now() }])
      setLastResponse(response)
      if (raw?.kind === 'action_plan' && raw.actionPlan?.planId) {
        const planId = raw.actionPlan.planId
        if (raw.actionPlan.plan) {
          setActionPlan({ planId, plan: raw.actionPlan.plan })
        } else {
          await refreshActionPlan(planId)
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong')
    } finally {
      setIsLoading(false)
    }
  }

  function handleKeyPress(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void handleSubmit()
    }
  }

  const showSuggestions = messages.length === 0 && !isLoading

  return (
    <div className="flex h-[calc(100vh-4rem)] flex-col">
      <div className="border-b border-border px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-foreground">Klasify AI</h1>
            <p className="text-sm text-muted-foreground">
              Ask about students, attendance, fees, exams, or follow-ups.
            </p>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4">
        {messages.length === 0 && <InitialState />}

        {error && (
          <div className="mx-auto mb-4 max-w-2xl">
            <div className="flex items-start gap-3 rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <span>{error}</span>
            </div>
          </div>
        )}

        {messages.map((msg, i) => (
          <MessageBubble key={i} message={msg} response={msg.role === 'assistant' ? lastResponse : null} />
        ))}

        {actionPlan && (
          <div className="mx-auto mb-4 max-w-2xl">
            <ActionPlanCard
              plan={actionPlan.plan}
              canApprove={canSendMessages}
              onApprove={handleApprove}
              onCancel={handleCancel}
              onRefresh={(planId) => refreshActionPlan(planId)}
            />
          </div>
        )}

        {isLoading && <ThinkingIndicator />}

        <div ref={scrollToBottomRef} />
      </div>

      <div className="border-t border-border p-4">
        {configured === false ? <NotConfiguredState /> : (
          <>
            {showSuggestions && (
              <div className="mb-3 flex flex-wrap gap-2">
                {SUGGESTED_QUESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => handleSuggestedClick(q)}
                    className="rounded-full border border-border bg-muted/40 px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-muted"
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}
            <form onSubmit={handleSubmit} className="flex gap-3">
              <Textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyPress}
                placeholder="Ask about your institute..."
                disabled={isLoading}
                className="min-h-[44px] resize-none border-border bg-input/30 text-sm"
                rows={1}
              />
              <Button
                type="submit"
                onClick={handleSubmit}
                disabled={isLoading || !input.trim()}
                size="icon"
                className="h-11 w-11 shrink-0"
              >
                {isLoading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </Button>
            </form>
            <p className="mt-1.5 text-xs text-muted-foreground">
              Press Enter to send, Shift+Enter for a new line.
            </p>
          </>
        )}
      </div>
        </div>
  )
}

function InitialState() {
  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-6 flex justify-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/5">
          <Bot className="h-6 w-6 text-primary" />
        </div>
      </div>
      <p className="text-center text-sm text-muted-foreground">
        Ask me anything about your coaching institute. I will look at your actual
        Klasify data to give you operational insights.
      </p>
    </div>
  )
}

function ThinkingIndicator() {
  return (
    <div className="mb-6 flex items-start gap-3">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/5">
        <Bot className="h-4 w-4 text-primary" />
      </div>
      <div className="space-y-1">
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Thinking</span>
          <span className="text-xs text-muted-foreground">
            <span className="animate-bounce delay-0">•</span>
            <span className="animate-bounce delay-150">•</span>
            <span className="animate-bounce delay-300">•</span>
          </span>
        </div>
        <div className="space-y-1">
          <Skeleton className="h-3 w-48" />
          <Skeleton className="h-3 w-40" />
          <Skeleton className="h-3 w-32" />
        </div>
      </div>
    </div>
  )
}

function NotConfiguredState() {
  return (
    <div className="rounded-lg border border-border bg-card/40 p-4 text-center">
      <Bot className="mx-auto mb-2 h-8 w-8 text-muted-foreground" />
      <p className="text-sm font-medium text-foreground">Klasify AI is not configured</p>
      <p className="mt-1 text-xs text-muted-foreground">
        Add your provider key in Settings → AI Assistant to start asking questions.
      </p>
    </div>
  )
}

interface MessageBubbleProps {
  message: ChatMessage
  response: CopilotResponse | null
}

function MessageBubble({ message, response }: MessageBubbleProps) {
  if (message.role === 'user') {
    return (
      <div className="mb-4 flex justify-end">
        <div className="max-w-[80%] rounded-lg bg-primary/10 px-4 py-2.5 text-sm text-foreground">
          {message.content}
        </div>
      </div>
    )
  }

  return (
    <div className="mb-6">
      <div className="flex items-start gap-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/5">
          <Bot className="h-4 w-4 text-primary" />
        </div>
        <div className="max-w-[85%] text-sm">
          {response ? (
            <>
              {response.summary && (
                <p className="mb-2 text-sm font-medium text-foreground">{response.summary}</p>
              )}
              <p className="mb-3 text-muted-foreground">{response.answer}</p>

              {response.insights.length > 0 && (
                <div className="mb-3 space-y-1.5">
                  {response.insights.map((insight, i) => (
                    <InsightCard key={i} insight={insight} />
                  ))}
                </div>
              )}

              {response.actions.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {response.actions.map((action, i) => (
                    <ActionLink key={i} action={action} />
                  ))}
                </div>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{message.content}</p>
          )}
        </div>
      </div>
    </div>
  )
}

function InsightCard({ insight }: { insight: CopilotInsight }) {
  const colorClass = SEVERITY_COLORS[insight.severity] || SEVERITY_COLORS.info
  return (
    <div className="flex items-start gap-2 rounded-md border bg-card/50 p-2 text-xs">
      <Badge variant="outline" className={cn('mt-0.5 border-none', colorClass)}>
        {insight.severity}
      </Badge>
      <div className="flex-1">
        <p className="font-medium text-foreground">{insight.title}</p>
        {insight.description && (
          <p className="mt-0.5 text-muted-foreground">{insight.description}</p>
        )}
      </div>
    </div>
  )
}

function ActionLink({ action }: { action: CopilotAction }) {
  const Icon = ACTION_ICONS[action.type]
  return (
    <a
      href={action.href}
      className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/30 px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-muted"
    >
      {action.label}
      <Icon className="h-3 w-3" />
    </a>
  )
}
