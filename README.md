<p align="center">
  <img src="public/logo.png" alt="LifeOS — Personal Operating System" width="640" />
</p>

<h1 align="center">LifeOS</h1>

<p align="center">
  <strong>A free, open-data, AI-connected personal operating system — tasks, boards, career, habits, notes and finance in one keyboard-first, terminal-styled web app.</strong>
</p>

<p align="center">
  <a href="https://github.com/swadhinbiswas/LIFEOS/actions/workflows/ci.yml"><img src="https://github.com/swadhinbiswas/LIFEOS/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI status" /></a>
  <img src="https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white" alt="Next.js 16" />
  <img src="https://img.shields.io/badge/Node.js-24-5FA04E?logo=nodedotjs&logoColor=white" alt="Node.js 24" />
  <img src="https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white" alt="TypeScript 6" />
  <a href="docs/SELF_HOSTING.md"><img src="https://img.shields.io/badge/Docker%20Compose-ready-2496ED?logo=docker&logoColor=white" alt="Docker Compose ready" /></a>
</p>

LifeOS is a personal operating system you can run yourself. Plan with Kanban boards and quick
capture, run a job search and build a CV, and keep habits, goals, notes, focus sessions, finance,
health, learning, contacts and reviews in one place — with a keyboard-first, terminal-inspired
interface.

It is also built to be automated. A REST API, MCP server, CLI, ingest endpoint and webhooks expose
the same services as the UI. An AI copilot reads your data and proposes changes for your approval;
an optional always-on autopilot works a persistent job queue to triage Gmail, write reply drafts,
send Telegram briefs and reminders, and schedule policy-gated social posts.

## A look inside

<p align="center">
  <img src="public/landing/dashboard-crop.png" alt="LifeOS dashboard showing habit consistency, KPIs and streaks" width="820" />
  <br />
  <em>Dashboard — habit consistency, KPIs and streaks (sample data)</em>
</p>

<p align="center">
  <img src="public/landing/board-crop.png" alt="LifeOS tasks board with filters, saved views and Kanban columns" width="820" />
  <br />
  <em>Tasks — quick capture, filters, saved views and a Kanban board (sample data)</em>
</p>

## What's inside

- **Tasks and Kanban boards** — inbox quick capture with natural-language dates, `#tags` and
  `!priorities`; Kanban and table views; filters and saved views; WIP limits; checklists, comments
  and attachments; fractional-index drag ordering; undo/redo; trash restore; board templates;
  CSV/JSON export.
- **Career** — a job-application pipeline, companies and contacts, follow-ups, funnel and source
  analytics, portfolio and interview prep, and a JSON Resume-compatible CV builder with versions,
  sharing, ATS checks and JSON, Markdown, DOCX or print-PDF export.
- **Life modules** — habits with streaks and freeze days, goals and key results, Markdown notes
  with wiki-links, backlinks and full-text search, calendar, focus timer, finance (accounts,
  transactions, budgets, subscriptions, obligations), health, learning, contacts, reviews, growth
  plans and notifications.
- **AI copilot** — a chat copilot and contextual actions over a shared catalogue of tools backed by
  the same services.
  Reads run freely; writes are approval-gated by default, and approvals are HMAC-signed. Bring your
  own key or use a configured platform provider: OpenAI, Anthropic, Google, OpenRouter, Command
  Code, OpenCode, OpenCode Go, or any OpenAI/Anthropic-compatible endpoint.
- **Autopilot** — a persistent job queue and idempotent scheduler, a fail-closed policy engine and
  approval queue, Gmail triage and reply drafts (never sends), opt-in add-only Gmail labels,
  Telegram morning briefs/evening reviews/reminders, and policy-gated X/LinkedIn drafting,
  scheduling and undo.
- **Automation and open data** — `POST /api/v1/ingest` for Shortcuts and automations, REST
  `/api/v1`, MCP `/api/mcp`, a `lifeos` CLI, HMAC-signed outgoing webhooks with retries, scoped
  personal API keys, full JSON/CSV/Markdown export and a 7-day account-deletion grace.
- **Yours to run** — SQLite/libSQL or Turso, Docker Compose with autopilot worker and backup
  sidecars, installable PWA with an offline shell, keyboard navigation, English/Bengali UI and
  multiple terminal themes (including imported OpenCode palettes). Every external service is
  optional and degrades to a documented fallback.

## Quickstart

**Requirements:** Node.js 24, pnpm 9.15 and a libSQL database URL (a local `file:` database is
fine).

```bash
pnpm install
cp .env.example .env
# Set DATABASE_URL=file:.data/lifeos.db and BETTER_AUTH_SECRET (openssl rand -base64 32)
mkdir -p .data
pnpm db:migrate
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000), create an account at `/sign-up`, and finish
the short onboarding. New accounts start empty — LifeOS never invents sample tasks or history for
you. Without `RESEND_API_KEY`, verification and password-reset links are written to `.data/outbox/`
and logged by the server.

`pnpm dev` applies pending migrations to a local file database automatically on startup.

## Self-hosting with Docker

```bash
cp .env.selfhost.example .env.selfhost
# Set BETTER_AUTH_SECRET and CRON_SECRET (each: openssl rand -base64 32);
# adjust LIFEOS_PORT and LIFEOS_URL together if not using http://localhost:3000
docker compose --env-file .env.selfhost up -d --build
```

One image runs three services against named volumes: the web app, the always-on autopilot worker
and a loopback SQLite/attachments backup sidecar. The app is health-checked at `/api/health`.
`NEXT_PUBLIC_APP_URL` and `LIFEOS_PORT` must agree or sign-in returns `403 INVALID_ORIGIN`.

For Turso, external cron, backups and restore, reverse proxies, optional integrations and the
local SQLite/WAL caveats, see [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md).

## Autopilot, with a brake

Every autonomous side effect passes the policy engine before it runs:

| Mode                 | Examples                                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Auto**             | Read, sort, tag, summarize, create/update tasks, remind, prepare drafts                                     |
| **Auto with limits** | Allowlisted templates/recipients/accounts within daily caps and an undo window                              |
| **Queue**            | Payments, deletion, new recipients, job applications, legal or sensitive messages, account/password changes |
| **Never automatic**  | Unknown actions fail closed to the approval queue                                                           |

- Gmail connections default to `gmail.readonly` + `gmail.compose`: LifeOS creates drafts and never
  sends. Gmail label write-back requires a separate explicit opt-in and is add-only.
- Telegram briefs, reviews and reminders use a verified chat link; without bot credentials they go
  to a local file outbox mock.
- Social publishing on X and LinkedIn is allowlisted and capped; undo removes the published post
  through the same official API.
- Daily AI run/cost ceilings apply per user. Pause an account on `/autopilot` or stop every
  account with the operator `AUTOPILOT_KILL_SWITCH`.
- Without AI or integration keys, deterministic rules, templates and file mocks keep the
  workflows working and testable.

## Automate anything

Create a scoped personal API key in **Settings → Integrations**. The key is shown once and stored
only as a hash.

```bash
# Quick capture — the same parser as the inbox
curl -sS http://localhost:3000/api/v1/ingest \
  -H "Authorization: Bearer $LIFEOS_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"text":"Follow up on the interview tomorrow 9am #career !1"}'
```

- **REST API** — `/api/v1`, cursor pagination, sparse fields, `ETag`/`If-Match`, rate-limit headers
  and one error envelope. Spec at `/api/v1/openapi.json`; reference at `/docs/api`.
- **MCP server** — `/api/mcp` (Streamable HTTP, Bearer API key) with tools, resources and prompts
  for AI agents.
- **CLI** — `LIFEOS_URL=http://localhost:3000 LIFEOS_KEY=lifeos_live_… pnpm cli today`.
- **Outgoing webhooks** — HMAC-SHA256 signed deliveries, exponential-backoff retries, replayable
  log and SSRF protection.

See [`docs/API.md`](docs/API.md) and [`docs/INGEST.md`](docs/INGEST.md).

## Configuration

Only `DATABASE_URL` and `BETTER_AUTH_SECRET` are required. Every integration is optional and
documented in [`.env.example`](.env.example); paired credentials must be set together or left
empty.

- **Email:** `RESEND_API_KEY` + `EMAIL_FROM`; unset uses a file outbox.
- **Rate limits and cache:** `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`; unset uses an
  in-memory per-process fallback.
- **AI:** `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`,
  `OPENROUTER_API_KEY`, `COMMANDCODE_API_KEY`, `OPENCODE_API_KEY`, `OPENCODE_GO_API_KEY`, or
  `AI_COMPATIBLE_BASE_URL` + `AI_COMPATIBLE_API_KEY` for Ollama/custom endpoints. Set
  `AI_ENCRYPTION_KEY` to encrypt stored provider/OAuth/webhook secrets at rest.
- **Autopilot:** `TELEGRAM_BOT_TOKEN` + `TELEGRAM_WEBHOOK_SECRET`, Gmail OAuth pair, X pair,
  LinkedIn pair, `CRON_SECRET` (guards `/api/cron/*` and the worker) and optional daily limits.
- **Other:** GitHub/Google sign-in pairs, Dodo billing (hidden unless enabled and keyed), WakaTime
  activity. Empty optional values mean "not configured", never a crash.

## Commands

| Command             | What it does                                                |
| ------------------- | ----------------------------------------------------------- |
| `pnpm dev`          | Development server (migrates a local file database)         |
| `pnpm build`        | Production build                                            |
| `pnpm start`        | Serve the production build                                  |
| `pnpm typecheck`    | TypeScript (strict)                                         |
| `pnpm lint`         | ESLint                                                      |
| `pnpm format:check` | Prettier check                                              |
| `pnpm test`         | Unit and integration tests (Vitest)                         |
| `pnpm eval`         | AI evaluation suite (tools, injection resistance, CV facts) |
| `pnpm e2e`          | End-to-end and axe accessibility tests (Playwright)         |
| `pnpm db:generate`  | Generate a migration from the Drizzle schema                |
| `pnpm db:migrate`   | Apply committed migrations (local or Turso)                 |
| `pnpm worker`       | Run the autopilot worker loop                               |
| `pnpm backup`       | Run a local SQLite/attachments backup                       |
| `pnpm cli`          | Run the API CLI (`lifeos today`, `add`, `jobs move`)        |

The standing gate is `typecheck` · `lint` · `format:check` · `test` · `build`, plus `eval` for AI
changes and `e2e` for anything that touches a route or UI. Run the full gate before opening a pull
request.

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — service-layer design, data flow and invariants
- [`docs/API.md`](docs/API.md) — REST, MCP, ingest, CLI and auth conventions
- [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md) — Docker, Turso, cron, backups and recovery
- [`docs/SECURITY.md`](docs/SECURITY.md) — security posture, guarantees and known gaps
- [`docs/DECISIONS.md`](docs/DECISIONS.md) — append-only architecture decision log
- [`docs/THEMING.md`](docs/THEMING.md) — theme tokens and customizer axes
- [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) — conventions, gate and project layout
- [`docs/INGEST.md`](docs/INGEST.md) — iOS Shortcut and quick-capture recipes
- [`CHANGELOG.md`](CHANGELOG.md) — what changed and what is next

In the running app, `/docs` renders the project documents and `/docs/api` is the interactive
OpenAPI reference. `/llms.txt` and `/llms-full.txt` give AI agents a machine-readable map.

## Contributing

Read [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) and the repository's `AGENTS.md` first. In
short: keep business logic in the service layer, scope every query by `user_id`, validate at every
boundary with Zod, record non-obvious decisions in `docs/DECISIONS.md`, and run the standing gate
before committing. Security issues and their current limitations are tracked in
[`docs/SECURITY.md`](docs/SECURITY.md).

## License

LifeOS is free to use and self-host. The source is published as source-available for use and
evaluation; no open-source license file has been added yet. The commercial NexaCRM template was
used only as a design reference — studied for measurements and re-implemented from scratch — and
none of its source or assets were copied (see ADR-002 in [`docs/DECISIONS.md`](docs/DECISIONS.md)).
