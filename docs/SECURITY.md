# Security

This is the security posture of the shipped code, reviewed against prompt §10. Each claim points at
the mechanism that enforces it; anything not yet true is listed under "Known gaps" rather than
implied.

## Tenant isolation

- Every service function takes an authenticated `userId` and every query filters it. There is one
  writer per table, so there is no side door around the rule.
- The isolation suite creates two users and proves user A cannot read, update, move, delete, search
  or export user B's data — through the UI actions, REST, MCP and the AI tools (`src/server/api/isolation.test.ts`).
- REST and MCP authenticate to the same services; scopes on an API key are an additional ceiling, not
  a substitute for the owner filter.

## Authentication and sessions

- Better Auth with email + password (Argon2id), email verification, and optional GitHub/Google OAuth
  (buttons appear only when the provider's env pair is set — ADR-023).
- Sessions live in the database with a secondary storage cache; cookies are httpOnly/SameSite, and
  the root layout performs the real session check (the proxy only redirects on cookie presence,
  ADR-026). Normal reads also use Better Auth's encrypted five-minute JWE session cache so a remote
  Redis round trip is not required for every render; that means a revoked session can remain
  authorized for up to five minutes on ordinary page reads. Sensitive auth operations use the
  authoritative server-side path, sign-out clears the cache, and the database remains the source of
  truth (ADR-099).
- Login and reset are rate-limited (Upstash sliding window; in-memory fallback) with a documented
  ceiling override for tests (ADR-039). Redis commands make one attempt with a 500 ms abort;
  cache/rate-limit/idempotency callers fail open explicitly rather than turning a cache outage into
  a hang.

## API keys

- `lifeos_live_<prefix>_<secret>`; only the SHA-256 hash and a prefix are stored, the token is shown
  once, keys are scoped, expirable and revocable, with last-used tracking (ADR-062).

## Secrets at rest

- **AI provider keys** are encrypted with AES-256-GCM using `AI_ENCRYPTION_KEY`; the plaintext is
  decrypted only in the server-side model factory and is never returned to the client — the UI shows
  a `••••1234` hint (ADR-074).
- **Webhook signing secrets** are AES-256-GCM encrypted at rest with the same helper; rows written
  before this change still verify (a plaintext read fallback) and are re-encrypted on their next
  write.
- **The WakaTime API key** is encrypted with the same helper and only ever surfaces as a `••••1234`
  hint; a service test and an e2e test both assert the plaintext is absent from the response
  (ADR-110). The stored activity is durations and labels — never file paths, source or keystrokes
  (see `docs/ACTIVITY.md`).
- `.env` is never committed; `.env.example` documents keys without values; `env.ts` validates the
  whole contract at boot and enforces paired variables.

## Input, output and injection

- Zod validates every boundary (Server Actions, REST, MCP, ingest, AI tool inputs).
- Notes are stored as Markdown and rendered as **text**, never `dangerouslySetInnerHTML`, so stored
  content cannot inject markup.
- The AI copilot treats user data as untrusted: it is wrapped in `<untrusted_data>` with a standing
  never-follow-instructions rule, every write is approval-gated, approvals are HMAC-signed with
  `TOOL_APPROVAL_SECRET` so a forged approval is rejected, and malicious fixtures prove an injected
  job description cannot cause a write (ADR-076/077/078, `pnpm eval`).

## Webhooks (outgoing and incoming)

- Outgoing deliveries are signed with HMAC-SHA256 (`x-lifeos-signature`) and retried on an
  exponential backoff; the log is replayable (ADR-066/069).
- Incoming Dodo webhooks verify the Standard Webhooks signature over the **raw** body and dedupe on
  the `webhook-id`, so a replay is a no-op (ADR-081).

## Autopilot (ADR-146…152)

- **Every autonomous side effect passes the policy engine.** Unknown actions fail closed to the
  approval queue; auto actions are limited to read/sort/tag/summarize/create-update tasks/remind/
  draft; sends and publishes run automatically only for allowlisted templates and recipients or
  accounts within daily caps; payments, deletion, new recipients, job applications, legal/sensitive
  messages and account/password changes always queue for the user's explicit decision.
- **Untrusted content stays data.** Email bodies and model inputs are wrapped in
  `<untrusted_data>` with standing never-follow-instructions rules; triage validates model JSON and
  falls back to deterministic heuristics. Gmail's default connection requests only
  `gmail.readonly` + `gmail.compose` (no send path; replies are drafts). Email organisation tags
  are local (`gmail_messages.tags`); actual Gmail label write-back is a separate explicit opt-in
  flow (`/api/integrations/gmail/connect?labels=1`) that requests `gmail.modify` only on user
  action, derives capability from the granted scopes, uses add-only `messages.modify` and never
  removes labels, marks read, archives, deletes or sends. The manual "Apply labels to existing
  mail" backfill (ADR-158) runs only on explicit user action through the same guarded add-only
  path and audited action keys. Token refresh merges stored scopes when the response omits them.
  Queued actions never block other work.
- **OAuth and tokens.** Gmail/X/LinkedIn use signed, expiring HMAC state tokens (X's PKCE verifier
  is encrypted inside the state) and AES-256-GCM encrypted access/refresh tokens at rest. Tokens
  never reach a client view; provider errors are status-only so tokens cannot leak into logs.
- **Telegram webhook** is hidden when unconfigured, verifies the secret-token header in constant
  time, and accepts only `/start <code>` (one-time, 10-minute, single-use) and `/stop`; all other
  message text is ignored.
- **Daily AI ceiling and kill switches.** `usageToday`/`withinDailyBudget` cap copilot and autopilot
  runs and cost micros per local day; a per-user kill switch (`/autopilot`) and operator
  `AUTOPILOT_KILL_SWITCH` stop scheduling and cancel queued jobs before handlers run.
- **SSRF surface:** the only user-supplied URLs are outgoing webhooks, already guarded by ADR-135;
  Gmail, Telegram, X and LinkedIn clients call fixed official API hosts only. Custom AI provider
  base URLs (ADR-155) are the second user-supplied fetch target and reuse the same guard (http/https,
  no credentials/query/fragment, DNS resolved, private/loopback/link-local/metadata blocked unless
  the operator explicitly sets `AI_ALLOW_PRIVATE_PROVIDER_URLS=true`); their API keys remain
  AES-256-GCM encrypted at rest and are never returned to the client or logged.

## Rate limits and abuse controls

- Sliding-window limits per API key and per IP on REST/MCP; auth endpoints have their own limits;
  the AI copilot is capped per user per month. All of them fail open on a Redis error by explicit
  decision (ADR-014), so an outage degrades rather than blocks.

## Privacy and data ownership

- Minimal analytics, no third-party trackers by default; no user content is used to train anything.
- GDPR-style export (full JSON, per-module CSV, Markdown notes, JSON Resume) and delete-account with
  a 7-day grace plus a `CRON_SECRET`-guarded purge; the audit log is user-visible (ADR-083).
- Provider calls disclose what is sent: the user's message plus a small context (goals, boards,
  habits, and memories only when the user enabled them).
- **WakaTime is the one outbound integration that reads rather than writes**, and it is opt-in per
  user: no key, no request. LifeOS sends it nothing — it fetches that account's own summaries — so
  connecting it does not disclose anything about the user's LifeOS data (ADR-110).

## Supply chain

- `pnpm-lock.yaml` is committed; CI runs the full gate; `pnpm audit` is run in CI and recorded in
  `docs/RELEASE.md`.

## Known gaps (deliberate, with next steps)

1. ~~Webhook secrets are not encrypted at rest~~ — **closed**: encrypted with the ADR-074 helper.
2. ~~No CSP~~ — **closed**: a conservative CSP (same-origin, `form-action 'self'`,
   `frame-ancestors 'none'`, no objects) ships from `next.config.ts`.
3. ~~**SSRF surface is small**~~ — **closed** for webhooks by ADR-135; autopilot provider clients
   call fixed official API hosts only and no feature accepts a user URL to fetch.
4. **TOTP 2FA and passkeys** are planned, not shipped.
5. **1 moderate `pnpm audit` advisory** in a dev-only chain (`drizzle-kit → @esbuild-kit → esbuild`
   ≤ 0.24.2); it affects esbuild's dev-server request handling, not our request path. Track the
   upstream bump.
