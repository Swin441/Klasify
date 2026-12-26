# Klasify — the operating system for coaching and tutoring institutes

> Admissions, batches, attendance, fees, exams, timetable, communication,
> and automation for coaching institutes, tutoring centres, and
> test-preparation businesses — self-hostable, with WhatsApp as a
> built-in channel, not the product.

[![License: MIT](https://img.shields.io/badge/License-MIT-violet.svg)](./LICENSE)
[![CI](https://github.com/Swin441/Klasify/actions/workflows/ci.yml/badge.svg)](https://github.com/Swin441/Klasify/actions/workflows/ci.yml)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-black?logo=nextdotjs)](https://nextjs.org)
[![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20Auth-3ecf8e?logo=supabase)](https://supabase.com)

This repo is the product — clone or fork it and run your own institute
OS. Full self-host docs live at [klasify.tech/docs](https://klasify.tech/docs).

## What you get out of the box

- **Institute overview** — a live command centre: active students,
  attendance, fee collection, exam performance, today's classes, and a
  prioritised attention centre that flags at-risk students.
- **Courses & batches** — build your catalogue (exam tracks, courses,
  batches with timing, mode, capacity, and fees).
- **Admissions & enquiry pipeline** — a Kanban funnel from enquiry to
  admission, with lead sources, counselling follow-ups, and payment
  state on every admission.
- **Students** — a directory with a 360° profile: fees, payments,
  attendance history, exam history, and communications in one place.
- **Attendance** — roster marking per batch and date, plus automated
  WhatsApp attendance requests after class with a review window.
- **Timetable** — today/week class operations, recurring classes, and
  one-click attendance start from a class.
- **Exams & results** — exam events per batch, subjects, marks entry,
  and per-student result history.
- **Fees & payments** — a per-student payment ledger with partial
  payments and race-safe recording.
- **WhatsApp inbox** on the official WhatsApp Business API — multiple
  staff on one number, per-conversation assignment, status, and notes.
- **Campaigns** — Meta-approved template broadcasts with delivery +
  read tracking and per-recipient variable substitution.
- **Institute automation** — high-value triggers (absence, low
  attendance, outstanding fees, admission welcome, exam results) with
  idempotent execution and an operational follow-up queue. No-code
  message automations and a visual flow builder are included.
- **Klasify AI** — one unified AI layer over your institute data. Bring
  your own OpenAI or Anthropic key (stored encrypted; no per-seat AI
  fee, your data stays yours). **ASK** natural-language questions about
  your institute, **UNDERSTAND** insights, analysis, and
  recommendations, and **ACT** through human-approved action plans —
  nothing executes without a click. Supports AI-assisted reply drafting,
  an auto-reply bot with human handoff, a knowledge base (Postgres
  full-text, or semantic pgvector when an embeddings key is set), and
  institute Q&A with insights and suggested actions for approval.
- **Team accounts** — invite staff by link, role-based access
  (owner / admin / agent / viewer), ownership transfer. Every install
  is account-scoped (one account = one institute).
- **Public REST API** (`/api/v1`) with scoped, revocable API keys —
  build your own integrations. See
  [docs/public-api.md](./docs/public-api.md).
- **MCP server** — drive Klasify from Claude, Cursor, and other AI
  assistants over the [Model Context Protocol](https://modelcontextprotocol.io).
  Read-only by default, opt-in writes. See [docs/mcp.md](./docs/mcp.md)
  (server in [`mcp-server/`](./mcp-server)).

## Why self-host?

Running Klasify yourself means:

- **Full ownership** — your code, your Supabase project, your domain,
  your data. No SaaS lock-in, no seat pricing.
- **Full customisation** — add the fields your institute needs, remove
  the modules you don't, redesign anything. The stack is boring on
  purpose (Next.js + Supabase + Tailwind) so the learning curve is
  short.
- **Real security primitives** — token encryption (AES-256-GCM), RLS
  on every table, HMAC-verified webhooks, CSP, rate limiting, CI
  typecheck/build on every PR.

Not a framework. Not an SDK. A concrete, working institute OS you can
stand up in an afternoon and make yours.

## Quick start

```bash
git clone https://github.com/Swin441/Klasify.git
cd Klasify
npm install
cp .env.local.example .env.local   # fill in Supabase + Meta creds
npm run dev
```

Open <http://localhost:3000>. You'll be redirected to `/login` (or
the institute overview if already signed in).

Prefer containers? See [docs/docker.md](./docs/docker.md) for the
Dockerfile + Docker Compose setup. Klasify also runs anywhere Node.js
does (Vercel, Railway, your own VPS).

## Deployment

Klasify ships with a `Dockerfile` and `docker-compose.yml` (see
[docs/docker.md](./docs/docker.md)) and runs on any Node.js host —
Vercel, Railway, Hostinger, or your own VPS. A step-by-step managed
deploy guide lives at
**[klasify.tech/docs/deployment-hostinger](https://klasify.tech/docs/deployment-hostinger)**.

## Documentation

Full self-host documentation — Supabase migrations, WhatsApp Business
API config, and production deploy — lives at
**[klasify.tech/docs](https://klasify.tech/docs)**.

Key pages:
- [Getting started](https://klasify.tech/docs/getting-started)
- [Supabase setup](https://klasify.tech/docs/supabase-setup)
- [WhatsApp setup](https://klasify.tech/docs/whatsapp-setup)
- [Environment variables](https://klasify.tech/docs/environment-variables)
- [Deploy on Hostinger](https://klasify.tech/docs/deployment-hostinger)
- [Architecture](https://klasify.tech/docs/architecture)
- [Troubleshooting](https://klasify.tech/docs/troubleshooting)

## Stack

- **App** — Next.js 16 (App Router), React 19, TypeScript, Tailwind v4.
- **Data** — Supabase (Postgres + Auth + Storage + RLS).
- **WhatsApp** — Meta Cloud API (official WhatsApp Business API).

## Contributing

Bug reports and security issues are welcome — see
[`CONTRIBUTING.md`](./CONTRIBUTING.md) and
[`.github/SECURITY.md`](./.github/SECURITY.md).

## License

[MIT](./LICENSE).
