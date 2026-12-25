# Changelog

All notable changes to LifeOS. The format follows [Keep a Changelog](https://keepachangelog.com/);
this project aims for [Semantic Versioning](https://semver.org/) from v0.1.0.

## [Unreleased] — autopilot (24/7)

### Added

- **Job queue and scheduler (ADR-146)** — SQLite-backed `autopilot_jobs` / `autopilot_job_logs`,
  unique dedupe keys, atomic claims, exponential retries, stale-lock reclaim, idempotent scheduler
  tick at `GET /api/cron/autopilot` and a Docker worker loop (`scripts/autopilot-worker.mjs`).
- **Policy engine and approval queue (ADR-147)** — pure AUTO / AUTO-WITH-LIMITS / QUEUE
  classification with allowlists, daily caps and undo windows; unknown actions fail closed; queued
  actions wait in `autopilot_actions` without blocking other work.
- **Gmail (ADR-148)** — official Gmail API OAuth with only `gmail.readonly` + `gmail.compose`,
  encrypted tokens, signed state, deterministic triage with optional AI enrichment on wrapped
  untrusted content, auto task creation, matched job-pipeline stage updates and reply drafts (never
  sent).
- **Telegram, briefs and reminders (ADR-149)** — one-time-code webhook linking with a verified
  secret header, file-outbox mock when unconfigured, real-data morning brief and evening review,
  reminder push through the notification sweep, all deduped per local day/reminder.
- **Social (ADR-150)** — drafts and schedules for X and LinkedIn through their official APIs only,
  policy-gated publishing with per-day caps, approval-queue execution, provider failure retry and a
  delete-based undo window.
- **`/autopilot` dashboard (ADR-151)** — kill switch (per-user + `AUTOPILOT_KILL_SWITCH`), approval
  queue, activity log, errors, AI usage/cost with daily limits, connection status, social composer,
  recent triage/drafts and policy settings; translated in en/bn.
- **Docker (ADR-152)** — compose `autopilot` worker and `backup` sidecar with heartbeat health
  checks, `restart: unless-stopped`, consistent `VACUUM INTO` snapshots + attachments copy and
  retention in a named `lifeos-backups` volume; docs in `docs/SELF_HOSTING.md`.
- **AI-narrated digests (ADR-153)** — opt-in `aiDigestNarration` setting rewrites deterministic
  morning/evening digests through the configured AI provider with `<untrusted_data>` wrapping,
  daily budget/usage accounting, dedupe before spending and deterministic fallback on no
  provider, budget exhaustion or provider error.
- **Extensible AI providers (ADR-154/155)** — pure provider registry; official OpenCode Console
  and OpenCode Go endpoints (`/openai/v1/chat/completions`, `x-opencode-session`, live model
  lists); catalog-persisted Command Code wire shape; user-configurable OpenAI/Anthropic-compatible
  custom endpoint with SSRF guard and encrypted key + base URL/shape columns (migration `0029`);
  live model catalog loading in `/settings/ai` with en/bn labels.
- **Local email tags and sorting (ADR-156)** — `gmail_messages.tags` (migration `0030`) with a
  fixed triage/action vocabulary, audited AUTO `data.tag` actions idempotent per message, exact tag
  filtering in `listTriagedMessages`, and tag display on `/autopilot`; Gmail OAuth scopes stay
  `gmail.readonly` + `gmail.compose` (no message mutation).
- **Opt-in Gmail label write-back (ADR-157)** — separate explicit `?labels=1` Gmail OAuth consent
  flow requesting `gmail.modify` only on user action; capability derived from granted scopes;
  cached `LifeOS/*` labels (`gmail_labels`, migration `0031`); add-only `messages.modify`; audited
  AUTO `data.tag` write-back action; refresh preserves granted scopes; `/autopilot` status,
  opt-in and return-to-minimal-access controls.
- **Manual Gmail label backfill (ADR-158)** — `Apply labels to existing mail` action on
  `/autopilot`; session-protected Server Action batches newest 25 eligible already-triaged
  messages per click, derives/persists missing local tags from stored triage fields, applies the
  same add-only audited labels, and is idempotent via the `gmail:labels:<id>` action keys.
- **Self-healing Gmail label cache (ADR-160)** — typed `GmailApiError` status; when
  `messages.modify` returns 400/404 the affected `gmail_labels` cache rows are invalidated,
  labels are re-resolved/recreated through the official API, and the add-only modify is retried
  once.

### Fixed

- **Code review corrections (ADR-159)** — Gmail backfill filters acted rows in SQL before its
  window; `email.triage` retries list failures instead of treating them as skips; duplicate
  executed Gmail auto-actions restore links/tags on retry; LinkedIn API version is configurable
  (`LINKEDIN_API_VERSION`, default `202611`); terminal jobs are pruned daily; worker HTTP timeout
  raised to 5 minutes.
- **Incremental Gmail fetch retry (ADR-161)** — transient per-message fetch failures (429/5xx/
  network) now return `ok:false` so the job queue retries with backoff; permanent 4xx responses
  (e.g. deleted message) are counted without failing the pass, and already-processed messages are
  skipped on retry.

### Security

- Autopilot OAuth tokens encrypted at rest; Gmail defaults to read/draft scopes and requests
  `gmail.modify` only through the explicit opt-in label write-back flow; signed expiring OAuth
  state with encrypted PKCE verifier; Telegram webhook secret checked in constant time; email text
  wrapped as untrusted data; daily AI run/cost ceilings for copilot and autopilot.

## [0.1.0] — 2026-09-25

The first complete build: the product, the open data surfaces, the AI copilot, billing-ready
plumbing and data ownership.

### Added

- **Shell and design system** — six themed presets with a live customizer, the TUI skin
  (Panel/StatusLine/Kbd/AsciiMeter/Spark), keyboard-first navigation, a command palette, a `?`
  cheat-sheet, and en/bn localization across every surface.
- **Boards and tasks** — Kanban and table views, fractional ordering, optimistic writes with
  version checks, undo/redo, saved views, bulk actions, virtualised long columns, natural-language
  capture, recurring tasks, and the Inbox/Today/Upcoming/Someday/Done system board.
- **Career** — a job pipeline on the board engine, companies, interviews, offers, funnel analytics,
  portfolio and skills (with a research-derived sample import), and interview prep.
- **Life modules** — habits with streaks, goals with derived key results, notes with backlinks and
  full-text search, calendar (month/week/agenda), focus timer, finance-lite, health-lite, learning,
  reviews, notifications, tags and cross-module links.
- **Open data (Phase 5)** — REST `/api/v1` with cursor pagination, sparse fields, ETag/If-Match and
  Idempotency-Key; a resource registry covering every module; an MCP server with tools, resources
  and prompts; `POST /api/v1/ingest`; HMAC webhooks with exponential-backoff retries; OpenAPI 3.1
  at `/api/v1/openapi.json` and a themed `/docs/api`.
- **AI copilot (Phase 6)** — provider-agnostic (BYO/platform/scripted), 28 tools over the service
  layer, approval-gated writes with HMAC-signed approvals, untrusted-data injection defenses, an
  eval suite (`pnpm eval`), memory, and opt-in proactive briefs/reviews.
- **Billing and data ownership (Phase 7)** — config-driven plans and entitlements, Dodo
  checkout/portal/webhook plumbing behind `BILLING_ENABLED=false`, full export/import, delete-account
  with a grace period, and a user-visible audit log.
- **Onboarding, templates, seed, landing (Phase 8)** — a research-derived labelled seed, starter
  profiles composed with board templates, the 60-second onboarding flow, a public TUI-hero landing,
  a no-account demo, and an in-app docs site.

### Security

- Tenant isolation enforced in the service layer and proven across every surface; API keys hashed and
  scoped; AI provider keys AES-256-GCM at rest; Zod at every boundary; signed tool approvals.

### Known limitations

- Webhook secrets are stored as plaintext, and CSP/security headers are not yet set — both tracked in
  `docs/SECURITY.md`.
- Resume/CV tools and the CV builder are not implemented; import is intentionally partial.
- Lighthouse budgets and the API load test are committed but were not run in this environment.
