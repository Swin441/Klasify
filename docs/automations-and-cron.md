# Cron & Automation Deployment

Klasify has two scheduled endpoints. Both are **GET**, authenticated by a
timing-safe comparison of the `x-cron-secret` request header against a
shared secret, and both return **503 when the secret is not configured**
(so an unconfigured deployment is inert, never insecure). Every pass is
idempotent and bounded — running them twice or concurrently is safe.

| Endpoint | Purpose | Secret env var |
| --- | --- | --- |
| `GET /api/automations/cron` | Drains due `automation_pending_executions` (automation Wait steps). Bounded to 50 per pass. | `AUTOMATION_CRON_SECRET` |
| `GET /api/attendance/cron` | Phase 15 automated attendance: prepares the attendance session for each class whose request delay has elapsed, then sends the WhatsApp attendance request to every admitted student exactly once. | `ATTENDANCE_CRON_SECRET` (falls back to `AUTOMATION_CRON_SECRET`) |
| `GET /api/fees/automation/cron` | Phase 2B installment reminders: evaluates every unpaid/partially-paid fee installment for today's Asia/Kolkata date against each account's `installment_reminder` rule and routes eligible ones through the existing Smart Follow-ups queue (idempotent — one reminder per installment per IST day). | `INSTALLMENT_REMINDER_CRON_SECRET` (falls back to `AUTOMATION_CRON_SECRET`) |

## 1. Set the secrets

```bash
openssl rand -hex 32   # once; use the same value for both or generate two
```

Set `AUTOMATION_CRON_SECRET` (and optionally a distinct
`ATTENDANCE_CRON_SECRET`) in your hosting environment. `.env.local.example`
documents every cron-related variable, including the optional
`ATTENDANCE_REQUEST_DELAY_MINUTES` (default 10) and
`ATTENDANCE_RESPONSE_WINDOW_HOURS` (default 6).

## 2. Schedule the pinger

The endpoints require a **custom `x-cron-secret` header**. Vercel Cron
only sends an automatic `Authorization: Bearer` header and cannot attach
custom headers, so use a scheduler that can:

**cron-job.org / EasyCron** — add header `x-cron-secret: <secret>` to a
GET monitor hitting each URL every 5 minutes.

**GitHub Actions** (every 5 minutes):

```yaml
on:
  schedule:
    - cron: "*/5 * * * *"
jobs:
  pinger:
    runs-on: ubuntu-latest
    steps:
      - run: |
          curl -fsS -H "x-cron-secret: $SECRET" https://YOUR-DOMAIN/api/automations/cron
          curl -fsS -H "x-cron-secret: $SECRET" https://YOUR-DOMAIN/api/attendance/cron
        env:
          SECRET: ${{ secrets.KLASIFY_CRON_SECRET }}
```

**System crontab:**

```cron
*/5 * * * * curl -fsS -H "x-cron-secret: $SECRET" https://YOUR-DOMAIN/api/attendance/cron >/dev/null
```

## 3. Behaviour guarantees (why safe to run often)

- **Attendance requests are deduped in the database**
  (`attendance_requests UNIQUE(account_id, scheduled_class_id,
  admission_id)`). Cron replays, retries and concurrent workers can
  never send a student a second request for the same class.
- **Installment reminders are deduped by the Smart Follow-ups execution
  core** (`automation_executions UNIQUE(account_id, dedupe_key)`; the
  dedupe window is one Asia/Kolkata calendar day per installment), so
  running `/api/fees/automation/cron` twice on the same day is a no-op.
- **Attendance sessions are created/reused idempotently** — one session
  per class; a concurrent run that loses the insert race reuses the
  winner.
- **Cancelled classes never trigger anything.**
- **Send failures are recorded** (`status='failed'`) and retried on the
  next pass; a failed send never marks a student absent.
- **Automation Wait-step drains** update row status in two-step
  UPDATE-by-id, so double execution cannot double-send.

## 4. Database migrations

Migrations are additive and ordered (`supabase/migrations/NNN_*.sql`).
Apply pending ones from a machine logged into the Supabase CLI:

```bash
supabase link --project-ref <ref>
supabase db push        # applies all unapplied migrations, in order
```

Verify afterwards that no migration is left pending:

```bash
supabase migration list
```

For the pilot launch, migrations **049** (optional class location) and
**050** (attendance automation: session lifecycle columns, source
column, `attendance_requests` table + RLS) must be applied if the
database was last migrated at 047/048. Both are idempotent and safe to
re-run. No destructive migration exists in the MVP set.

## 5. WhatsApp / Meta manual verification (production only)

Cannot be verified from the repository — perform once per deployment:

1. Meta app: WhatsApp product added; Business Account connected.
2. `META_APP_SECRET` matches the app's App Secret (webhook signatures).
3. Webhook subscribed to `messages` field, verify token accepted
   (`GET /api/whatsapp/webhook` handshake).
4. In institute Settings → WhatsApp: access token saved (encrypted at
   rest with `ENCRYPTION_KEY`) and phone number ID correct.
5. Send one outbound message; confirm delivery status webhooks arrive.
6. Reply from a student phone; confirm the message lands in Inbox.
7. Attendance template/interactive flow: schedule a test class, wait
   for the request, answer both buttons once, verify the attendance
   register and that the response window then ignores repeats.
8. One template approved by Meta (required outside the 24h customer
   service window).
