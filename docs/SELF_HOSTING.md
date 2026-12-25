# Self-hosting

LifeOS runs anywhere Node 24 and a libSQL/SQLite database run. Nothing requires a paid service: every
external dependency degrades to a documented fallback.

## Requirements

- Node 24, pnpm 9.15
- A libSQL database: a file (`file:.data/lifeos.db`) for a single box, or Turso for a hosted setup
- Optional: Upstash (rate limits), Resend (email), an AI provider key, Dodo (billing, test mode),
  Telegram bot / Gmail OAuth / X / LinkedIn OAuth (autopilot integrations)

## Quickstart

```bash
pnpm install
cp .env.example .env
pnpm db:migrate
pnpm build
pnpm start            # http://localhost:3000
```

Create your account at `/sign-up` (the verification link is written to `.data/outbox/` when Resend is
not configured — read it from the file or the server log).

## Environment

Only two variables are required:

| Variable             | Purpose                                |
| -------------------- | -------------------------------------- |
| `DATABASE_URL`       | `file:.data/lifeos.db` or `libsql://…` |
| `BETTER_AUTH_SECRET` | ≥16 chars; `openssl rand -base64 32`   |

### Turso

Two variables, not one. Keep the token out of the URL:

```bash
DATABASE_URL=libsql://<your-database>.turso.io
TURSO_AUTH_TOKEN=<the token from `turso db tokens issue`>
```

The host is not a secret and the token is, so splitting them means `DATABASE_URL` can be printed,
diffed and pasted into a runbook, and `env.ts` can reject the one genuinely broken combination
(`TURSO_AUTH_TOKEN` next to a `file:` URL). A `?authToken=` embedded in the URL also works, but
then the URL itself is a credential.

Then apply the schema. `pnpm db:migrate` prints the host it is about to write to before it writes,
and is the sanctioned way to migrate a shared database — `scripts/dev-migrate.mjs` deliberately
skips remote URLs so a developer's `pnpm dev` can never migrate production by accident (ADR-121).

Everything else is optional and documented in `.env.example`, grouped by the ADR that introduced it:
`TURSO_AUTH_TOKEN`, `BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL`, `TRUSTED_ORIGINS`, Upstash pair,
Resend pair + `EMAIL_FROM`, OAuth pairs, `BILLING_ENABLED` + Dodo keys, `CRON_SECRET`, the AI keys
(`AI_ENCRYPTION_KEY`, `TOOL_APPROVAL_SECRET`, `OPENAI_API_KEY`/`ANTHROPIC_API_KEY`/
`GOOGLE_GENERATIVE_AI_API_KEY`/`OPENROUTER_API_KEY`/`COMMANDCODE_API_KEY`/`OPENCODE_API_KEY`/
`OPENCODE_GO_API_KEY`/`AI_COMPATIBLE_BASE_URL`/`AI_COMPATIBLE_API_KEY`,
`AI_ALLOW_PRIVATE_PROVIDER_URLS`, `AI_DEFAULT_PROVIDER`, `AI_DEFAULT_MODEL`, `AI_SCRIPTED`,
`LINKEDIN_API_VERSION`), and the
autopilot keys (`AUTOPILOT_KILL_SWITCH`, `AUTOPILOT_DAILY_AI_RUNS`,
`AUTOPILOT_DAILY_AI_BUDGET_MICROS`, Telegram pair, Gmail pair, X pair, LinkedIn pair, `BACKUP_*`).

If you serve the app on a host that differs from `NEXT_PUBLIC_APP_URL` (a second domain, a tunnel, a
reverse proxy), list those origins in `TRUSTED_ORIGINS` (comma-separated) or sign-in returns
`403 INVALID_ORIGIN` — Better Auth only trusts its base URL plus that list (ADR-092).

Paired variables are enforced at boot: setting half of a pair is a startup error, not a silent
half-configured feature. When the Upstash pair is present, Redis accelerates Better Auth sessions,
rate limits and API idempotency but is never the source of truth. Normal session reads use a
five-minute encrypted cookie cache; Redis commands make one attempt that aborts after 500 ms, and
cache/rate-limit/idempotency paths fail open. If Redis is slow or unavailable, expect a cache miss
or a bounded request rather than a multi-second retry hang (ADR-099).

## Docker

Prefer Docker Compose, below — it is this plus a volume, a health check and the environment spelled
out. The raw form, for reference:

```bash
docker build -t lifeos .
docker run --rm -p 3000:3000 \
  -e DATABASE_URL=file:/data/lifeos.db \
  -e BETTER_AUTH_SECRET="$(openssl rand -base64 32)" \
  -v lifeos-data:/data \
  lifeos
```

The image runs migrations on start (`pnpm db:migrate`) then `pnpm start`. Mount a volume at `/data`
so the SQLite file survives restarts.

### Without Redis: what you are actually trading

Upstash is optional and nothing breaks without it. The fallback is an in-memory `Map`, and it is
the fallback in **every** environment — including production. Being concrete about what that costs,
because "optional" should not have to mean "and you will not notice":

| What              | With the in-memory fallback                                               |
| ----------------- | ------------------------------------------------------------------------- |
| Sessions          | Signed cookies still work; Better Auth's secondary storage is per-process |
| Rate limits       | Per-process, and reset by a restart                                       |
| Idempotency keys  | Per-process, so a retry across a restart is not deduplicated              |
| Multiple replicas | Each keeps its own — needs sticky sessions, or set Upstash                |

So for **one container on one box** — the normal self-host — the only real cost is that a restart
signs everybody out and empties the rate-limit counters. That is usually fine. For **two or more
replicas** it is not: set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, or pin traffic to
one replica.

The boot log says which of the two you got and what the fallback costs, so nobody has to infer it
from a string that says "dev" on a production box.

### Docker Compose

The short path, and the one to use. It is the `Dockerfile` plus a named volume, a health check and
the environment already spelled out.

**Verified, not asserted.** The stack was built and run: `docker compose build` succeeds,
`up -d` starts, `/api/health` answers `200` with `{"ok":true,"database":"file"}` and 19/19
migrations applied, `/` and `/sign-up` both render, `down` leaves the named volume in place, and
`up` again comes back healthy on the same database. Two real defects were found by doing that and
would not have been found by reading the Dockerfile — see the ADR.

```bash
cp .env.selfhost.example .env.selfhost
$EDITOR .env.selfhost          # set BETTER_AUTH_SECRET at minimum
docker compose --env-file .env.selfhost up -d
```

Three services share one image and the named data volume: the web app (`lifeos`), the always-on
autopilot scheduler loop (`autopilot`), and the SQLite/attachments backup loop (`backup`). The
`autopilot` service calls `/api/cron/autopilot` every `AUTOPILOT_TICK_SECONDS` and has a heartbeat
healthcheck; the `backup` service writes consistent `VACUUM INTO` snapshots plus attachments to the
`lifeos-backups` volume every `BACKUP_INTERVAL_SECONDS` and keeps `BACKUP_KEEP_DAYS` days.

Two things it does that the raw `docker run` above does not. The volume is **named**, not anonymous,
so `docker compose down` keeps the database — an anonymous layer is deleted with the container,
which is a very quiet way to lose a year of habit history. And there is a health check against
`/api/health`, so `depends_on: condition: service_healthy` and an orchestrator's readiness probe both
have something real to ask. `CRON_SECRET` is required in the env file because the worker and every
scheduled route need it; `openssl rand -base64 32`.

`NEXT_PUBLIC_APP_URL` and `LIFEOS_PORT` must agree, or sign-in returns `403 INVALID_ORIGIN`
(ADR-092). Change the host port in `LIFEOS_PORT` and the URL to match.

### Local SQLite: WAL and the lock

The app puts a file-backed database into **WAL** journal mode with a 10 s busy timeout (ADR-102), so
a read is never blocked by a write and two writers queue instead of erroring out. Two consequences
for a self-hosted box:

- The database directory gains `lifeos.db-wal` and `lifeos.db-shm` sidecar files. **Back up all
  three** together, or use `sqlite3 .data/lifeos.db ".backup out.db"` — copying only the `.db` file
  while the app is running can miss recent writes.
- WAL needs a filesystem with working shared-memory support. A local disk is fine; some network
  mounts (older NFS, certain SMB configurations) are not — put the database on local storage, or use
  Turso (`libsql://…`), where the pragmas are simply ignored.

## Scheduled work

Five `CRON_SECRET`-guarded routes expect a scheduler (Vercel Cron, QStash, plain cron, or the Docker
`autopilot` worker which calls the first one on an interval):

| Route                 | Recommended cadence  | What it does                                                                      |
| --------------------- | -------------------- | --------------------------------------------------------------------------------- |
| `/api/cron/autopilot` | every minute         | Autopilot tick: enqueues due digests/triage/social and runs due jobs with retries |
| `/api/cron/webhooks`  | every 5 minutes      | Retries due webhook deliveries                                                    |
| `/api/cron/activity`  | hourly (`0 * * * *`) | Refreshes each WakaTime connection, at most hourly                                |
| `/api/cron/proactive` | daily (review Fri)   | Generates opted-in AI briefs/reviews                                              |
| `/api/cron/purge`     | daily                | Purges accounts past their deletion grace                                         |

`/api/cron/autopilot` is idempotent: schedules dedupe by user + local day/time bucket, jobs dedupe by
key, and claims are atomic. The Docker worker (`pnpm worker`) is the default always-on driver; an
external cron can call the same route safely. `AUTOPILOT_KILL_SWITCH=true` is the operator emergency
stop; the per-user kill switch is on `/autopilot`.

`/api/cron/activity` throttles **per account** against `last_synced_at`, so calling it more often
than hourly costs nothing extra (ADR-129). It is optional in practice: without it, a WakaTime
connection is refreshed by the button on `/settings/activity`.

Call them with `Authorization: Bearer $CRON_SECRET`; without the secret the routes return 404.

### External cron (no Docker)

The Docker stack runs the `autopilot` worker for you. On a VM or PaaS without compose, schedule the
same routes from cron (or the platform scheduler) using the secret in an env file — never inline it
in a world-readable crontab:

```cron
# /etc/cron.d/lifeos — replace the URL; CRON_SECRET is read from /etc/lifeos.env
* * * * * root . /etc/lifeos.env && curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://lifeos.example/api/cron/autopilot >/dev/null
0 * * * * root . /etc/lifeos.env && curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://lifeos.example/api/cron/activity >/dev/null
5 * * * * root . /etc/lifeos.env && curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://lifeos.example/api/cron/webhooks >/dev/null
0 7 * * * root . /etc/lifeos.env && curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://lifeos.example/api/cron/proactive >/dev/null
30 3 * * * root . /etc/lifeos.env && curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://lifeos.example/api/cron/purge >/dev/null
```

`/api/cron/autopilot` is idempotent, so running it alongside the worker or a platform scheduler is
safe. For local SQLite backups without Docker, run `pnpm backup` (or `node scripts/backup.mjs
--once`) daily from the same cron with `BACKUP_DIR`, `ATTACHMENTS_DIR` and `BACKUP_KEEP_DAYS` set.

### Autopilot integrations (ADR-148…150)

- **Telegram:** set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` together, point the bot
  webhook at `/api/webhooks/telegram` with the same `secret_token`, and optionally set
  `TELEGRAM_BOT_USERNAME` for t.me link deep links. On `/autopilot`, generate a one-time code and
  send `/start <code>` to the bot. Without the pair, generated digests/reminders are written to
  `.data/telegram-outbox` as a documented mock.
- **Gmail:** set `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, optional `GMAIL_REDIRECT_URI`. Connect
  first with the minimum scopes `gmail.readonly` + `gmail.compose`; LifeOS creates drafts and
  never sends mail. The optional **Enable Gmail labels** button on `/autopilot` re-runs consent with
  `gmail.modify` added so LifeOS can create `LifeOS/*` labels and add them to messages (add-only;
  no archive/delete/read-marking); once enabled, **Apply labels to existing mail** backfills
  already-triaged messages in small batches. Without the pair the connect button is hidden and
  manual triage reports "not configured".
- **X / LinkedIn:** set the provider client id/secret pair and optional redirect URI. Only official
  APIs are called; publishing is policy-gated and allowlisted templates/accounts can auto-publish
  within the daily cap, with a delete-based undo window.
- **AI:** the autopilot runs deterministically without an AI key (rules-based triage, template
  drafts, real-count digests). A configured provider (BYO or platform key) enriches Gmail triage and
  drafts; daily limits apply to both the copilot and autopilot.

The local outbox files contain no secrets or tokens; `AI_ENCRYPTION_KEY` protects stored Gmail and
social OAuth tokens at rest, so rotating it requires reconnecting those integrations.

## Demo data

New accounts start empty. There is no sample-data option: a personal OS that fills a fresh account
with a month of invented tasks, focus sessions and habit logs is showing you data that is not yours
(ADR-123).

## Health and backups

- `GET /api/health` reports the process, database state and migration drift for liveness/readiness
  probes. The compose `lifeos`, `autopilot` and `backup` services each have a heartbeat/healthcheck
  and `restart: unless-stopped`.
- The compose `backup` service (`pnpm backup` locally) runs `scripts/backup.mjs`: it snapshots a
  local `file:` database with `VACUUM INTO` (consistent while the app is writing, unlike copying a
  live WAL file), copies `ATTACHMENTS_DIR`, writes a manifest, and prunes snapshots older than
  `BACKUP_KEEP_DAYS` (default 7). Snapshots live in the named `lifeos-backups` volume, one level
  above `/backups`.
- **Restore (file database):** stop the stack (`docker compose --env-file .env.selfhost down`),
  locate the `lifeos-backups` and `lifeos-data` volumes on the host (or copy files out with a
  throwaway container), keep the current files as a safety copy, copy the chosen `lifeos-*.db`
  snapshot over `lifeos.db` (removing stale `-wal`/`-shm` sidecars from the old file) and restore the
  matching `attachments-*` directory, then `up -d` again. Verify with `GET /api/health`.
- **Remote Turso:** the backup script deliberately logs that remote databases are skipped and
  writes only a heartbeat; use Turso's point-in-time recovery/backups. The logical export each user
  can take from `/settings/data` remains available in every deployment.
- Secrets are never included in backups; keep `.env`/`.env.selfhost` in your own secret store.
