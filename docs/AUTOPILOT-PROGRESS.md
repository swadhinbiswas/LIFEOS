# Autopilot progress — always-on LifeOS (24/7)

> Read this first every session. Work on branch `feat/autopilot-24-7`. One small feature at a time;
> never merge to `master`, never deploy to production, never use real accounts/data.
> Decisions are recorded in `docs/DECISIONS.md` (ADR-146 … ADR-161).

## Build order

- [x] **1. Job queue and scheduler** — SQLite-backed jobs (`autopilot_jobs` / `autopilot_job_logs`),
      retries with backoff, unique dedupe keys, atomic claims, stale-lock reclaim, job logs,
      idempotent scheduler tick, `CRON_SECRET` route `/api/cron/autopilot` and worker script.
      Tests: `src/server/autopilot/{jobs,scheduler,pipeline}.test.ts`.
- [x] **2. Policy engine** — AUTO / AUTO WITH LIMITS / QUEUE classification, fail-closed unknown,
      approval queue (`autopilot_actions`), allowlists/templates/accounts, daily send+publish caps,
      undo window, kill switch (per-user + env). Tests: `policy.test.ts`, `actions.test.ts`.
- [x] **3. Gmail** — official Gmail API OAuth (`gmail.readonly` + `gmail.compose`, signed state,
      encrypted tokens), deterministic triage + optional AI enrichment on `<untrusted_data>`,
      auto-create tasks, update matched job pipeline, draft replies only (never send). Routes:
      `/api/integrations/gmail/{connect,callback}`. Tests: `src/server/gmail/triage.test.ts`.
- [x] **4. Calendar, reminders, morning brief, evening review via Telegram** — one-time code link,
      verified webhook `/api/webhooks/telegram`, outbox mock when unconfigured, real-data digests
      with calendar/habits/tasks, reminder delivery through the notification sweep, all idempotent.
      Tests: `src/server/telegram/telegram.test.ts`, `src/server/autopilot/digests.test.ts`.
- [x] **5. Social media** — draft/schedule posts, official X API v2 + LinkedIn Posts API only,
      OAuth routes `/api/integrations/social/[provider]/{connect,callback}`, encrypted tokens,
      policy-gated publishing (allowlists/caps), approval execution, undo via official delete.
      Tests: `src/server/social/social.test.ts`.
- [x] **6. Dashboard** — `/autopilot`: kill switch, approval queue, activity log, errors, AI
      usage/cost + daily limits, connections (Telegram/Gmail/social), social composer/schedules,
      recent triage/drafts, allowlist/schedule/limit settings; en/bn translations, nav + skeleton,
      axe route list and `tests/e2e/autopilot.spec.ts`.
- [x] **7. Docker deployment** — compose `autopilot` worker + `backup` sidecar, heartbeat health
      checks, `restart: unless-stopped`, consistent `VACUUM INTO` snapshots + attachments copy +
      retention in `lifeos-backups`; docs in `docs/SELF_HOSTING.md`; `.env.example`/
      `.env.selfhost.example` updated. Worker and backup scripts smoke-tested manually.

## Gate (last run)

- [x] `pnpm typecheck`
- [x] `pnpm lint`
- [x] `pnpm format:check`
- [x] `pnpm test` — **781 tests / 107 files** passed (incl. queue, policy, actions, scheduler,
      handlers/pipeline, Gmail triage, Telegram, digests/reminders and social tests)
- [x] `pnpm build`
- [x] `pnpm eval` — 9/9
- [x] Targeted e2e `tests/e2e/autopilot.spec.ts` + `a11y.spec.ts` — **5 passed** (warmup,
      dashboard incl. narration toggle persistence, axe all routes × six presets, job detail)
- Manual: `scripts/backup.mjs --once` against a temp DB + attachments restored data; remote DB
  skipped honestly; `scripts/autopilot-worker.mjs --once` against a mock HTTP server wrote heartbeat;
  `docker compose config` validated all three services.

## Follow-up work (post-build)

- [x] **AI-narrated autopilot digests (ADR-153)** — opt-in `ai_digest_narration` setting
      (migration 0028), mockable narration with `<untrusted_data source="digest">` wrapping, daily
      budget + usage recording, dedupe before model call, deterministic fallback; UI toggle,
      en/bn translations and `digest-narration.test.ts` + e2e persistence check.
- [x] External-cron example for non-Docker hosts — documented in `docs/SELF_HOSTING.md`
      (secret-safe `/etc/cron.d` example plus local `pnpm backup` cron note).
- [x] **AI provider registry, OpenCode/OpenCode Go and custom endpoints (ADR-154/155)** —
      registry-driven providers/catalogs; OpenCode PAYG + Go official endpoints with session
      header; Command Code catalog shape persistence; user-configurable OpenAI/Anthropic-compatible
      custom endpoint with SSRF guard, encrypted key + base URL/shape columns (migration 0029);
      model catalog actions/UI; tests + e2e route coverage.
- [x] **Local email tags and sorting (ADR-156)** — `gmail_messages.tags` (migration 0030),
      tag vocabulary + audited `data.tag` AUTO action, service tag filter, dashboard chips;
      Gmail label write-back deliberately deferred pending explicit `gmail.modify` consent flow.
- [x] **Explicit opt-in Gmail label write-back (ADR-157)** — separate `?labels=1` OAuth flow
      requesting `gmail.modify` only on user action; capability derived from granted scopes;
      `gmail_labels` cache (migration 0031); official Labels API + message/modify add-only;
      best-effort audited action; refresh preserves scopes; UI status/opt-in/minimal link; tests.
- [x] **Manual label sync for already-triaged mail (ADR-158)** — session-protected Server Action +
      `/autopilot` button; newest 25 eligible processed messages per call; derives missing tags
      from stored triage fields and writes them locally; add-only Gmail labels; audited AUTO
      `data.tag` per message; idempotent via existing `gmail:labels:<id>` action keys; tests.

## Session log

### 2026-12-25 — session 1 (complete)

- Read AGENTS.md, README.md, docs/HANDOFF.md, docs/DECISIONS.md (tail), docs/MVP-SCOPE.md,
  docs/GAPS.md, docs/ARCHITECTURE.md, docs/SECURITY.md and the source for boards, AI, email,
  notifications, reminders, webhooks, REST/MCP, cron and Docker.
- Created branch `feat/autopilot-24-7`; appended ADR-146 … ADR-152 before implementation.
- Reused: service layer, `audit_log`, `ai_usage`, `ai/crypto`, `resolveModel`, board/career/habit
  services, notifications + reminders, `CRON_SECRET` cron pattern, Docker + health, TUI panels,
  i18n catalog and skeleton/axe/e2e conventions.
- Migration 0027 adds `autopilot_settings`, `autopilot_jobs`, `autopilot_job_logs`,
  `autopilot_actions`, `telegram_links`, `telegram_link_codes`, `gmail_connections`,
  `gmail_messages`, `gmail_drafts`, `social_accounts`, `social_posts`.
- Blocked / keys needed (all mocked and documented, no code blocked):
  - Telegram: `TELEGRAM_BOT_TOKEN` + `TELEGRAM_WEBHOOK_SECRET` (+ optional `TELEGRAM_BOT_USERNAME`);
    absent = `.data/telegram-outbox` mock, as exercised in tests/e2e.
  - Gmail: `GMAIL_CLIENT_ID` + `GMAIL_CLIENT_SECRET` (+ optional `GMAIL_REDIRECT_URI`); absent =
    connect UI hidden and manual triage returns "not configured"; tests use a fake transport.
  - X: `X_CLIENT_ID` + `X_CLIENT_SECRET`; LinkedIn: `LINKEDIN_CLIENT_ID` + `LINKEDIN_CLIENT_SECRET`;
    absent = connect buttons hidden/replaced by honest status; tests use a fake transport.
  - AI provider key: optional; deterministic triage/template drafts/digests work without one;
    scripted/fake model covers the AI-enrichment path.
- Next task: merge/release decision is the user's (branch left unmerged, nothing pushed or deployed).
  Follow-ups if desired: real Gmail/X/LinkedIn OAuth smoke tests with owner keys, inbox label/tag
  actions (would need a wider Gmail scope or Gmail modify scope, intentionally not requested yet),
  AI-narrated autopilot digests, and an external-cron example for non-Docker hosts.

### 2026-12-25 — session 2 (complete)

- Read `docs/AUTOPILOT-PROGRESS.md`; branch clean on `feat/autopilot-24-7` after session 1 commits.
- Built **AI-narrated autopilot digests (ADR-153)** without requiring a provider key: migration
  `0028` adds `autopilot_settings.ai_digest_narration` (default false); settings schema/service/UI
  and en/bn messages updated; digests narrate via configured/injected model with `<untrusted_data>`
  wrapping, daily run/cost budget + `ai_usage` recording, pre-narration dedupe, and deterministic
  fallback for disabled/no provider/limit/provider error; handlers unchanged.
- Added **external-cron example** for non-Docker hosts in `docs/SELF_HOSTING.md`.
- Gate green: typecheck, lint, format:check, 785 unit tests (108 files), 9/9 evals, build,
  autopilot e2e + full axe sweep (5 passed).
- Blocked on owner keys still: real Gmail/X/LinkedIn/Telegram OAuth smoke tests (fake transports and
  Telegram mock outbox cover the paths). Next: user review/merge decision; optional next follow-up
  remains Gmail label/tag actions, deliberately deferred to avoid widening OAuth scopes.

### 2026-12-25 — session 3 (complete)

- Read `docs/AUTOPILOT-PROGRESS.md`; branch clean on `feat/autopilot-24-7` after session 2.
- User direction: use real AI provider endpoints (OpenCode, Command Code, similar gateways) and
  make it possible to add any provider. Researched official OpenCode docs live (Console/Go base
  URLs, inference model lists, session header) and Command Code's existing catalog behavior.
- Built **provider registry + OpenCode/OpenCode Go (ADR-154)**: pure `src/config/ai-providers.ts`
  metadata drives labels, platform-key env lookup and wire family; `src/server/ai/opencode.ts`
  uses the verified `https://opencode.ai/inference[/go]/openai/v1/chat/completions` endpoint with
  `x-opencode-session` stable hash; live model lists from `/inference[/go]/v1/models`; Command Code
  catalog shape persisted in `ai_prefs.modelShape` / `ai_credentials.api_shape` and preferred over
  the naming heuristic.
- Built **custom compatible endpoints + catalogs (ADR-155)**: migration `0029` adds
  `ai_credentials.base_url` / `api_shape`; `compatible` supports user-saved base URL + OpenAI or
  Anthropic wire shape with save-time + request-time SSRF guard (`AI_ALLOW_PRIVATE_PROVIDER_URLS`
  opt-in); `fetchProviderCatalog` covers Command Code, OpenCode, OpenCode Go and custom `/models`;
  `/settings/ai` loads live catalogs and shows custom fields, en/bn labels; `.env.example`,
  self-host example, compose and docs updated.
- Gate green: typecheck, lint, format:check, **810 unit tests (112 files)**, 9/9 evals, build,
  e2e `ai-settings.spec.ts` 5 passed + `a11y.spec.ts` 4 passed; `docker compose config` valid.
- Blocked on owner keys still: live calls to real provider keys are not made here; all endpoints
  are proven against stubbed fetch in tests and the real model catalogs were verified live.
- Next: user review/merge decision; optional next follow-up remains Gmail label/tag actions
  (deferred to avoid widening OAuth scopes) or real-key smoke tests once keys are available.

### 2026-12-25 — session 4 (complete)

- Read `docs/AUTOPILOT-PROGRESS.md`; branch clean on `feat/autopilot-24-7` after session 3.
- User asked to do the next task properly. Chose Gmail label/tag follow-up; verified Google's
  Gmail scope table live (no narrow message-label scope: `gmail.labels` edits definitions only,
  applying labels needs restricted `gmail.modify`). Recorded ADR-156 before code.
- Built **local email tags and sorting (ADR-156)**: migration `0030` adds `gmail_messages.tags`;
  `src/server/gmail/tags.ts` fixed vocabulary + liberal parser; triage records an audited AUTO
  `data.tag` action per message (deduped by `gmail:tags:<gmailId>`), stores category + applied
  action tags (+ `ai-triaged` only when AI classification was accepted); `listTriagedMessages`
  supports exact tag filtering; `/autopilot` shows tags on recent triaged mail. Gmail OAuth scopes
  remain `gmail.readonly` + `gmail.compose`; no message is mutated in Gmail. Gmail label write-back
  deferred pending an explicit `gmail.modify` consent flow (ADR-156).
- Gate green: typecheck, lint, format:check, **813 unit tests (113 files)**, 9/9 evals, build,
  e2e `autopilot.spec.ts` + `a11y.spec.ts` 5 passed (full axe × six presets).
- Blocked on owner keys still: real Gmail OAuth smoke test; fake Gmail transport covers triage,
  tasks, job updates, drafts and tags. Next: user review/merge decision; optional Gmail label
  write-back requires explicit scope consent.

### 2026-12-25 — session 5 (complete)

- Read `docs/AUTOPILOT-PROGRESS.md`; branch clean on `feat/autopilot-24-7` after session 4.
- Built **explicit opt-in Gmail label write-back (ADR-157)**: separate
  `/api/integrations/gmail/connect?labels=1` OAuth flow requested only on user action, adding
  `gmail.modify` to the default `gmail.readonly` + `gmail.compose`; signed state records requested
  mode; callback stores only actually granted scopes; connection view derives `labelWriteBack`
  from granted scopes; refresh merges stored scopes when the token response omits them.
- Added migration `0031` `gmail_labels` cache; official Gmail Labels API list/create and
  add-only `messages/{id}/modify` (`applyLabelsToMessage`); triage applies `LifeOS/*` labels only
  when capability present, records a separate audited `data.tag` action keyed
  `gmail:labels:<gmailId>`, increments `labelsApplied`, and keeps local tags/other actions intact
  if label write-back fails.
- `/autopilot` Gmail section shows labels on/off, explicit "Enable Gmail labels (broader
  permission)" opt-in link, "Use minimal Gmail access" return link, and bilingual explanation.
- Gate green: typecheck, lint, format:check, **824 unit tests (117 files)**, 9/9 evals, build,
  e2e `autopilot.spec.ts` + `a11y.spec.ts` **5 passed** (full axe × six presets).
- Blocked on owner keys still: live Gmail consent/write-back smoke test; fake label-capable
  transport, OAuth scope/fallback mocks and connection refresh tests cover all paths.
- Next: user review/merge decision; optional follow-ups are real-key smoke tests once keys exist
  or live re-label action for previously triaged messages (currently new triage passes only).

### 2026-12-25 — session 6 (complete)

- Read `docs/AUTOPILOT-PROGRESS.md`; branch clean on `feat/autopilot-24-7` after session 5.
- Built **manual Gmail label backfill (ADR-158)**: `syncTriagedGmailLabels` + session-protected
  `syncGmailLabelsAction`; `/autopilot` Gmail section (labels on) shows **Apply labels to existing
  mail**. Processes newest max 25 eligible processed messages per click (service cap 100), skips
  rows with existing `gmail:labels:<id>` actions (executed or failed) and untriaged/untagged rows;
  derives missing tags from stored category/card/application/draft/AI fields via
  `deriveTagsForStoredMessage` and persists them locally; applies Gmail labels through the same
  add-only official path and audited AUTO `data.tag` action. Extracted shared
  `runGmailAutoAction` helper for triage + backfill.
- Gate green: typecheck, lint, format:check, **828 unit tests (118 files)**, 9/9 evals, build,
  e2e `autopilot.spec.ts` + `a11y.spec.ts` **5 passed** (full axe × six presets).
- Blocked on owner keys still: live Gmail label sync smoke test; fake label-capable transport and
  DB integration tests cover batching, derivation, capability gating, failure retention and
  idempotency.
- Next: user review/merge decision; optional follow-up is real-key smoke tests once keys exist
  (no further planned code follow-up left in the backlog).

### 2026-12-25 — session 7 (code review pass, complete)

- Read `docs/AUTOPILOT-PROGRESS.md`; branch clean on `feat/autopilot-24-7` after session 6.
- Conducted a correctness/security/concurrency/test review of the full branch delta vs master.
  Findings + fixes recorded in ADR-159 before code:
  - **Relabel window bug (fixed):** acted-message filtering now happens in SQL before the 200-row
    window (plus taggable-row prefilter); test seeds 200 acted newer rows + 1 older eligible row.
  - **Triage handler retry order (fixed):** `email.triage` now throws on `ok:false` before the
    skipped branch, so Gmail list failures retry via the queue; mocked-handler tests pin failure,
    genuine skip and success.
  - **Duplicate auto-action recovery (fixed):** `runGmailAutoAction` returns the existing parsed
    result/status; triage restores card/job/draft links and action tags after a partial-run retry
    without duplicating actions/tasks; regression test covers pre-existing task action.
  - **LinkedIn API version (fixed):** replaced stale `202401` with `LINKEDIN_API_VERSION` (YYYYMM,
    default `202611`) + env docs/compose; fetch-stub wire tests now cover official X and LinkedIn
    publish/delete requests, headers and status-only errors.
  - **Job/log growth (fixed):** `runAutopilotTick` prunes terminal jobs older than 30 days at UTC
    minute 0 (best-effort); pipeline test proves an old dead job is removed.
  - **Worker abort (fixed):** HTTP timeout raised from 30s to 5 minutes to cover a full batch.
- Non-blocking observations recorded for future work: per-message Gmail fetch failures remain
  best-effort within a pass; a Gmail label deleted remotely leaves a stale cached id until a future
  refresh feature; OAuth connect start is a GET (state + consent screen protect it, a POST start
  would be stricter); real-key smoke tests still pending owner keys.
- Gate green: typecheck, lint, format:check, **835 unit tests (120 files)**, 9/9 evals, build,
  `docker compose config`, script syntax checks; no route/component changes so prior e2e remains
  valid and was not re-run.
- Next: user review/merge decision; optional real-key smoke tests once keys are available.

### 2026-12-25 — session 8 (complete)

- Read `docs/AUTOPILOT-PROGRESS.md`; branch clean on `feat/autopilot-24-7` after session 7.
- Built **self-healing Gmail label cache (ADR-160)** from the review's stale-cache observation:
  `GmailApiError` now carries the HTTP status; `applyLabelsToMessage` invalidates only the
  affected `gmail_labels` rows on a 400/404, re-resolves/recreates labels through the official
  Labels API and retries the add-only modify once (reports `recovered: true`); non-recoverable
  errors still fail immediately. Label-validating fake-transport test proves remote deletion
  recovery and cache refresh.
- Gate green: typecheck, lint, format:check, **836 unit tests (120 files)**, 9/9 evals, build.
  No route/component changes, so prior e2e remains valid and was not re-run.
- Blocked on owner keys still: live Gmail label/recovery smoke test; all paths covered with fake
  transports/DB tests. Next: user review/merge decision; optional real-key smoke tests.

### 2026-12-25 — session 9 (complete)

- Read `docs/AUTOPILOT-PROGRESS.md`; branch clean on `feat/autopilot-24-7` after session 8.
- Built **incremental Gmail fetch retry (ADR-161)** from the review observation: classify
  per-message errors via `GmailApiError.status` (408/429/5xx/network/DB retryable; 400/401/403/404
  non-retryable); after a partial pass with retryable failures, return `ok:false` with counts and
  `"N message fetch(es) failed"` so `email.triage` retries via queue backoff; processed messages
  are skipped and never duplicated. Tests cover transient 500 retry after partial pass and
  permanent 404 pass behavior.
- Gate green: typecheck, lint, format:check, **838 unit tests (120 files)**, 9/9 evals, build.
  No route/component changes, prior e2e remains valid and was not re-run.
- Blocked on owner keys still: live Gmail label/fetch smoke tests; fake transport and DB tests
  cover all paths. Next: user review/merge decision; optional real-key smoke tests or POST-based
  OAuth connect hardening.
