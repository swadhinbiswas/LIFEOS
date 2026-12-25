/**
 * Single env contract (ADR-027): validated once at module load on the server.
 * Server-only — client code must never import this file.
 * Missing optional credentials map to documented fallbacks (ADRs 020–023),
 * never to a crash: file DB, in-memory rate limiter, file outbox, hidden OAuth.
 */
import { z } from "zod";

// ADR-027: this module also loads under drizzle-kit, vitest and playwright, where nothing
// has read .env yet. loadEnvFile never overrides variables already in process.env (verified
// on Node 24), so Next.js's own .env handling is unaffected; a missing file is normal in CI.
try {
  process.loadEnvFile();
} catch {
  /* no .env — variables come from the process environment */
}

const pairs: Array<[string, string]> = [
  ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"],
  ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"],
  ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
];

const envSchema = z
  .object({
    // ADR-020: file:.data/lifeos.db for dev/test, libsql://… (+ token) for Turso
    DATABASE_URL: z.string().min(1),
    TURSO_AUTH_TOKEN: z.string().min(1).optional(),
    // Where uploaded attachment bytes live. Defaults to /data/attachments, beside the database,
    // so a single volume backs up both (ADR-140). Override for S3-compatible storage later.
    ATTACHMENTS_DIR: z.string().min(1).optional(),
    // ADR-030: required always — dev/.env gets a locally generated value, CI generates per run
    BETTER_AUTH_SECRET: z.string().min(16),
    BETTER_AUTH_URL: z.url().optional(),
    NEXT_PUBLIC_APP_URL: z.url().optional(),
    // ADR-092: extra origins Better Auth accepts state-changing requests from (CSRF check), as a
    // comma-separated list. Needed when the app is reached on a host other than the base URL
    // (a LAN IP, a tunnel, a second domain). Development also trusts the machine's own addresses.
    TRUSTED_ORIGINS: z.string().optional(),
    // ADR-021: both or neither (enforced below); absent = in-memory dev fallback
    UPSTASH_REDIS_REST_URL: z.url().optional(),
    UPSTASH_REDIS_REST_TOKEN: z.string().min(1).optional(),
    // ADR-022: present = Resend, absent = file outbox in .data/outbox
    RESEND_API_KEY: z.string().min(1).optional(),
    EMAIL_FROM: z.string().min(1).optional(),
    // ADR-023: both or neither (enforced below); absent = provider buttons hidden
    GITHUB_CLIENT_ID: z.string().min(1).optional(),
    GITHUB_CLIENT_SECRET: z.string().min(1).optional(),
    GOOGLE_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
    // ADR-013: keep false until Dodo go-live
    BILLING_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    // ADR-039: optional ceiling for the auth rate-limit special rules. The limiter stays on
    // everywhere (ADR-037); the E2E run raises the ceiling because BA's defaults (3 / 10 s for
    // /sign-in*) assume distinct client IPs and the suite signs in several times from localhost.
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().optional(),
    // ADR-069: guards the webhook retry cron route. Absent = the route is hidden (404).
    CRON_SECRET: z.string().min(16).optional(),
    // ADR-135: the webhook SSRF guard blocks loopback/private/link-local targets by default. A
    // developer pointing a webhook at a local listener — and the suite that proves delivery works
    // against a real server — turns it off explicitly. A deployment never should.
    WEBHOOK_ALLOW_PRIVATE_TARGETS: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    // --- AI copilot (ADR-073…078) ---
    // ADR-074: 32-byte key (base64) for AES-256-GCM at-rest secrets. Absent = a dev/test key
    // derived from BETTER_AUTH_SECRET; in production, absent disables saving provider keys.
    AI_ENCRYPTION_KEY: z.string().min(1).optional(),
    // ADR-076: HMAC-signs tool approvals so a client-forged approval is rejected. Absent =
    // approvals are still required, but not cryptographically bound (dev only).
    TOOL_APPROVAL_SECRET: z.string().min(16).optional(),
    // ADR-075: deterministic scripted model for dev/demo/e2e when no provider key is configured.
    AI_SCRIPTED: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    // Operator (platform) provider keys — any one enables that provider for every user.
    OPENAI_API_KEY: z.string().min(1).optional(),
    ANTHROPIC_API_KEY: z.string().min(1).optional(),
    GOOGLE_GENERATIVE_AI_API_KEY: z.string().min(1).optional(),
    OPENROUTER_API_KEY: z.string().min(1).optional(),
    /** Command Code Provider API. Optional: one key in front of Claude, GPT, Gemini and open models. */
    COMMANDCODE_API_KEY: z.string().min(1).optional(),
    /** OpenCode Console pay-as-you-go key (ADR-154). */
    OPENCODE_API_KEY: z.string().min(1).optional(),
    /** OpenCode Go subscription key (falls back to OPENCODE_API_KEY when absent). */
    OPENCODE_GO_API_KEY: z.string().min(1).optional(),
    // Ollama or any OpenAI-compatible endpoint (ADR-075).
    AI_COMPATIBLE_BASE_URL: z.url().optional(),
    AI_COMPATIBLE_API_KEY: z.string().min(1).optional(),
    // ADR-155: user-supplied custom provider base URLs reuse the webhook SSRF guard. Private
    // addresses stay blocked unless an operator explicitly opts in for local endpoints.
    AI_ALLOW_PRIVATE_PROVIDER_URLS: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    AI_DEFAULT_PROVIDER: z.string().min(1).optional(),
    AI_DEFAULT_MODEL: z.string().min(1).optional(),
    // --- Billing (ADR-013/080/081): all optional; billing UI stays hidden unless enabled + keyed ---
    DODO_PAYMENTS_API_KEY: z.string().min(1).optional(),
    DODO_PAYMENTS_WEBHOOK_KEY: z.string().min(1).optional(),
    DODO_PAYMENTS_RETURN_URL: z.url().optional(),
    DODO_PAYMENTS_ENVIRONMENT: z.enum(["test_mode", "live_mode"]).optional(),
    /** Product ids from the Dodo dashboard; a plan without one is not offered. */
    DODO_PRODUCT_PRO: z.string().min(1).optional(),
    DODO_PRODUCT_TEAM: z.string().min(1).optional(),
    // --- Autopilot (ADR-146…152): always-on agent integrations ---
    // Telegram delivery is on when both the bot token and the webhook secret are set; absent = the
    // documented file outbox mock. The username is only needed to render a t.me deep link.
    TELEGRAM_BOT_TOKEN: z.string().min(1).optional(),
    TELEGRAM_WEBHOOK_SECRET: z.string().min(1).optional(),
    TELEGRAM_BOT_USERNAME: z.string().min(1).optional(),
    // Gmail OAuth app (official API, readonly + compose scopes). Absent = connect UI hidden.
    GMAIL_CLIENT_ID: z.string().min(1).optional(),
    GMAIL_CLIENT_SECRET: z.string().min(1).optional(),
    GMAIL_REDIRECT_URI: z.url().optional(),
    // Social providers (official APIs only). Absent = provider connect UI hidden.
    X_CLIENT_ID: z.string().min(1).optional(),
    X_CLIENT_SECRET: z.string().min(1).optional(),
    X_REDIRECT_URI: z.url().optional(),
    LINKEDIN_CLIENT_ID: z.string().min(1).optional(),
    LINKEDIN_CLIENT_SECRET: z.string().min(1).optional(),
    LINKEDIN_REDIRECT_URI: z.url().optional(),
    // ADR-159: LinkedIn versioned Posts API header (YYYYMM). Defaults to 202611; update when
    // LinkedIn sunsets a version.
    LINKEDIN_API_VERSION: z
      .string()
      .regex(/^\d{4}(0[1-9]|1[0-2])$/u, "use YYYYMM")
      .optional(),
    // Operator emergency stop for the whole autopilot (per-user kill switch is in settings).
    AUTOPILOT_KILL_SWITCH: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    // Worker loop interval and daily AI ceiling overrides.
    AUTOPILOT_TICK_SECONDS: z.coerce.number().int().min(5).max(3600).optional(),
    AUTOPILOT_DAILY_AI_BUDGET_MICROS: z.coerce.number().int().positive().optional(),
    AUTOPILOT_DAILY_AI_RUNS: z.coerce.number().int().positive().optional(),
  })
  .superRefine((env, ctx) => {
    for (const [a, b] of pairs) {
      const hasA = env[a as keyof typeof env] !== undefined;
      const hasB = env[b as keyof typeof env] !== undefined;
      if (hasA !== hasB) {
        ctx.addIssue({
          code: "custom",
          message: `${a} and ${b} must be set together (or both left empty)`,
          path: [hasA ? b : a],
        });
      }
    }
    for (const [a, b] of [
      ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET"],
      ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET"],
      ["X_CLIENT_ID", "X_CLIENT_SECRET"],
      ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
    ] as const) {
      const hasA = env[a] !== undefined;
      const hasB = env[b] !== undefined;
      if (hasA !== hasB) {
        ctx.addIssue({
          code: "custom",
          message: `${a} and ${b} must be set together (or both left empty)`,
          path: [hasA ? b : a],
        });
      }
    }
    if (env.TURSO_AUTH_TOKEN && env.DATABASE_URL.startsWith("file:")) {
      ctx.addIssue({
        code: "custom",
        message: "TURSO_AUTH_TOKEN requires a libsql:// DATABASE_URL, not a file: URL",
        path: ["TURSO_AUTH_TOKEN"],
      });
    }
  });

/**
 * `.env.example` ships every optional key with an empty value, and a self-hoster may well leave
 * them empty. An empty string means **not configured** for every key — without this, copying the
 * example file verbatim fails validation ("Invalid URL", "Too small") for keys nobody set.
 */
const configuredEnv = (source: NodeJS.ProcessEnv): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string" && value.trim() === "") continue;
    if (value !== undefined) out[key] = value;
  }
  return out;
};

const parsed = envSchema.safeParse(configuredEnv(process.env));

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("\n");
  throw new Error(`Invalid environment variables:\n${issues}\nSee .env.example.`);
}

export const env = Object.freeze(parsed.data);

/** ADR-021 — real Upstash client when configured */
export const hasUpstash = Boolean(env.UPSTASH_REDIS_REST_URL);
/** ADR-022 — Resend transport when keyed */
export const hasResend = Boolean(env.RESEND_API_KEY);
/** ADR-023 — OAuth providers offered ⇔ env complete */
export const hasGithub = Boolean(env.GITHUB_CLIENT_ID);
export const hasGoogle = Boolean(env.GOOGLE_CLIENT_ID);
/** ADR-020 — cloud (Turso) vs local file database */
export const isCloudDb =
  env.DATABASE_URL.startsWith("libsql://") || env.DATABASE_URL.startsWith("https://");
/** ADR-013 — billing stays hidden until go-live */
export const billingEnabled = env.BILLING_ENABLED;
/** ADR-075 — the scripted model is available when explicitly enabled (dev/demo/e2e). */
export const aiScripted = env.AI_SCRIPTED;
/** ADR-135 — the webhook SSRF guard, downgradable for a developer's own machine and the suite. */
export const webhookAllowPrivateTargets = env.WEBHOOK_ALLOW_PRIVATE_TARGETS;
/** ADR-155 — allow user-configured provider base URLs to target loopback/private hosts (dev opt-in). */
export const aiAllowPrivateProviderUrls = env.AI_ALLOW_PRIVATE_PROVIDER_URLS;
/** ADR-074 — at-rest encryption is usable (real key, or the documented dev/test fallback). */
export const hasAiEncryption =
  Boolean(env.AI_ENCRYPTION_KEY) || process.env.NODE_ENV !== "production";
/** ADR-075 — at least one platform provider key is configured. */
export const hasPlatformAi = Boolean(
  env.OPENAI_API_KEY ||
  env.ANTHROPIC_API_KEY ||
  env.GOOGLE_GENERATIVE_AI_API_KEY ||
  env.OPENROUTER_API_KEY ||
  env.AI_COMPATIBLE_BASE_URL,
);
/**
 * ADR-080/082 — billing is available only when the flag is on **and** the Dodo keys and webhook
 * secret are present. Everything billing-related keys off this single signal.
 */
export const billingReady =
  billingEnabled && Boolean(env.DODO_PAYMENTS_API_KEY && env.DODO_PAYMENTS_WEBHOOK_KEY);
export const dodoEnvironment = env.DODO_PAYMENTS_ENVIRONMENT ?? "test_mode";

// --- Autopilot (ADR-146…152) ---
export const telegramConfigured = Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_WEBHOOK_SECRET);
export const gmailConfigured = Boolean(env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET);
export const xConfigured = Boolean(env.X_CLIENT_ID && env.X_CLIENT_SECRET);
export const linkedinConfigured = Boolean(env.LINKEDIN_CLIENT_ID && env.LINKEDIN_CLIENT_SECRET);
/** Operator emergency stop; the per-user kill switch is stored separately. */
export const autopilotKillSwitch = env.AUTOPILOT_KILL_SWITCH;
