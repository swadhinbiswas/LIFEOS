import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

import { users } from "./identity";

/**
 * Always-on autopilot tables (ADR-146…152). Every row is user-owned and every query filters by
 * `user_id`; the only writers are the services in `src/server/autopilot`, `gmail`, `telegram` and
 * `social`, each acting as a thin adapter over the shared service layer.
 */

const timestamps = () => ({
  created_at: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updated_at: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdate(() => new Date()),
});

export const autopilot_settings = sqliteTable(
  "autopilot_settings",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    /** Per-user emergency stop; the global env flag is an additional operator stop (ADR-151). */
    kill_switch: integer("kill_switch", { mode: "boolean" }).notNull().default(false),
    morning_brief_enabled: integer("morning_brief_enabled", { mode: "boolean" })
      .notNull()
      .default(true),
    morning_brief_time: text("morning_brief_time").notNull().default("08:00"),
    evening_review_enabled: integer("evening_review_enabled", { mode: "boolean" })
      .notNull()
      .default(true),
    evening_review_time: text("evening_review_time").notNull().default("21:00"),
    email_triage_enabled: integer("email_triage_enabled", { mode: "boolean" })
      .notNull()
      .default(true),
    reminders_enabled: integer("reminders_enabled", { mode: "boolean" }).notNull().default(true),
    social_publish_enabled: integer("social_publish_enabled", { mode: "boolean" })
      .notNull()
      .default(true),
    /** Opt-in AI narration of deterministic morning/evening digests (ADR-153). */
    ai_digest_narration: integer("ai_digest_narration", { mode: "boolean" })
      .notNull()
      .default(false),
    daily_send_cap: integer("daily_send_cap").notNull().default(10),
    daily_publish_cap: integer("daily_publish_cap").notNull().default(5),
    /** Monthly/daily AI ceilings are config/env defaults; the column stores a user override. */
    daily_ai_budget_micros: integer("daily_ai_budget_micros").notNull().default(1_000_000),
    daily_ai_runs: integer("daily_ai_runs").notNull().default(100),
    undo_window_minutes: integer("undo_window_minutes").notNull().default(15),
    /** JSON arrays of allowlisted recipients / templates / social account ids (ADR-147). */
    allowed_recipients: text("allowed_recipients").notNull().default("[]"),
    allowed_templates: text("allowed_templates").notNull().default("[]"),
    allowed_accounts: text("allowed_accounts").notNull().default("[]"),
    ...timestamps(),
  },
  (t) => [index("autopilot_settings_user_idx").on(t.user_id)],
);

export const telegram_links = sqliteTable(
  "telegram_links",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    chat_id: text("chat_id").notNull().unique(),
    username: text("username"),
    linked_at: integer("linked_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    ...timestamps(),
  },
  (t) => [index("telegram_links_user_idx").on(t.user_id)],
);

export const telegram_link_codes = sqliteTable(
  "telegram_link_codes",
  {
    code: text("code").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expires_at: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    used_at: integer("used_at", { mode: "timestamp_ms" }),
    created_at: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [index("telegram_link_codes_user_idx").on(t.user_id)],
);

export const autopilot_jobs = sqliteTable(
  "autopilot_jobs",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    payload: text("payload").notNull().default("{}"),
    /** queued | running | succeeded | failed | dead | cancelled */
    status: text("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    max_attempts: integer("max_attempts").notNull().default(3),
    run_at: integer("run_at", { mode: "timestamp_ms" }).notNull(),
    locked_by: text("locked_by"),
    locked_at: integer("locked_at", { mode: "timestamp_ms" }),
    started_at: integer("started_at", { mode: "timestamp_ms" }),
    finished_at: integer("finished_at", { mode: "timestamp_ms" }),
    last_error: text("last_error"),
    /** Idempotency key: unique per user (NULL allowed and distinct in SQLite). */
    dedupe_key: text("dedupe_key"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("autopilot_jobs_dedupe_unq").on(t.user_id, t.dedupe_key),
    index("autopilot_jobs_due_idx").on(t.status, t.run_at),
    index("autopilot_jobs_user_idx").on(t.user_id, t.created_at),
  ],
);

export const autopilot_job_logs = sqliteTable(
  "autopilot_job_logs",
  {
    id: text("id").primaryKey(),
    job_id: text("job_id")
      .notNull()
      .references(() => autopilot_jobs.id, { onDelete: "cascade" }),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** info | warn | error */
    level: text("level").notNull().default("info"),
    message: text("message").notNull(),
    detail: text("detail"),
    created_at: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    index("autopilot_job_logs_job_idx").on(t.job_id, t.created_at),
    index("autopilot_job_logs_user_idx").on(t.user_id, t.created_at),
  ],
);

export const autopilot_actions = sqliteTable(
  "autopilot_actions",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Policy action verb, e.g. `social.publish`, `email.send`, `task.create` (ADR-147). */
    action: text("action").notNull(),
    /** gmail | social | scheduler | telegram | manual | autopilot */
    source: text("source").notNull().default("autopilot"),
    /** auto | limited | queue */
    classification: text("classification").notNull(),
    /** awaiting_approval | approved | rejected | executed | failed | undone | expired */
    status: text("status").notNull().default("awaiting_approval"),
    summary: text("summary").notNull().default(""),
    reason: text("reason"),
    template_key: text("template_key"),
    recipient: text("recipient"),
    account_id: text("account_id"),
    payload: text("payload").notNull().default("{}"),
    result: text("result"),
    error: text("error"),
    dedupe_key: text("dedupe_key"),
    undo_deadline: integer("undo_deadline", { mode: "timestamp_ms" }),
    approved_at: integer("approved_at", { mode: "timestamp_ms" }),
    executed_at: integer("executed_at", { mode: "timestamp_ms" }),
    undone_at: integer("undone_at", { mode: "timestamp_ms" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("autopilot_actions_dedupe_unq").on(t.user_id, t.dedupe_key),
    index("autopilot_actions_status_idx").on(t.user_id, t.status, t.created_at),
    index("autopilot_actions_cost_idx").on(t.user_id, t.action, t.executed_at),
  ],
);

// ---------------------------------------------------------------------------
// Gmail (ADR-148)
// ---------------------------------------------------------------------------

export const gmail_connections = sqliteTable(
  "gmail_connections",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    access_token_encrypted: text("access_token_encrypted").notNull(),
    refresh_token_encrypted: text("refresh_token_encrypted"),
    token_expires_at: integer("token_expires_at", { mode: "timestamp_ms" }),
    scopes: text("scopes").notNull().default(""),
    /** connected | needs_reconnect */
    status: text("status").notNull().default("connected"),
    ...timestamps(),
  },
  (t) => [index("gmail_connections_user_idx").on(t.user_id)],
);

export const gmail_messages = sqliteTable(
  "gmail_messages",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    gmail_id: text("gmail_id").notNull(),
    thread_id: text("thread_id"),
    from_address: text("from_address").notNull().default(""),
    from_name: text("from_name").notNull().default(""),
    subject: text("subject").notNull().default(""),
    snippet: text("snippet").notNull().default(""),
    body_text: text("body_text").notNull().default(""),
    received_at: integer("received_at", { mode: "timestamp_ms" }).notNull(),
    labels: text("labels").notNull().default("[]"),
    /** Local LifeOS organisation tags (ADR-156): JSON array; never modifies Gmail messages. */
    tags: text("tags").notNull().default("[]"),
    /** needs_reply | deadline | job | worth_knowing | skip */
    triage_category: text("triage_category"),
    triage_summary: text("triage_summary"),
    /** Full validated triage JSON, including a job update or suggested draft. */
    triage_json: text("triage_json"),
    processed_at: integer("processed_at", { mode: "timestamp_ms" }),
    card_id: text("card_id"),
    application_id: text("application_id"),
    draft_id: text("draft_id"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gmail_messages_dedupe_unq").on(t.user_id, t.gmail_id),
    index("gmail_messages_user_idx").on(t.user_id, t.received_at),
  ],
);

export const gmail_drafts = sqliteTable(
  "gmail_drafts",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    gmail_message_id: text("gmail_message_id").notNull(),
    gmail_thread_id: text("gmail_thread_id"),
    gmail_draft_id: text("gmail_draft_id"),
    to_address: text("to_address").notNull().default(""),
    subject: text("subject").notNull().default(""),
    body: text("body").notNull(),
    /** draft | discarded (never sent by LifeOS) */
    status: text("status").notNull().default("draft"),
    ...timestamps(),
  },
  (t) => [index("gmail_drafts_user_idx").on(t.user_id, t.created_at)],
);

/**
 * Cached Gmail label ids per user (ADR-157). Labels are only created/applied when a connection
 * explicitly opted into `gmail.modify`; the unique name key prevents duplicate label creation.
 */
export const gmail_labels = sqliteTable(
  "gmail_labels",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    gmail_label_id: text("gmail_label_id").notNull(),
    ...timestamps(),
  },
  (t) => [uniqueIndex("gmail_labels_user_name_unq").on(t.user_id, t.name)],
);

// ---------------------------------------------------------------------------
// Social (ADR-150)
// ---------------------------------------------------------------------------

export const social_accounts = sqliteTable(
  "social_accounts",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** x | linkedin */
    provider: text("provider").notNull(),
    external_id: text("external_id").notNull(),
    handle: text("handle").notNull().default(""),
    access_token_encrypted: text("access_token_encrypted").notNull(),
    refresh_token_encrypted: text("refresh_token_encrypted"),
    token_expires_at: integer("token_expires_at", { mode: "timestamp_ms" }),
    scopes: text("scopes").notNull().default(""),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("social_accounts_unq").on(t.user_id, t.provider, t.external_id),
    index("social_accounts_user_idx").on(t.user_id),
  ],
);

export const social_posts = sqliteTable(
  "social_posts",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    account_id: text("account_id")
      .notNull()
      .references(() => social_accounts.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    template_key: text("template_key"),
    /** draft | scheduled | published | failed | cancelled | deleted */
    status: text("status").notNull().default("draft"),
    scheduled_for: integer("scheduled_for", { mode: "timestamp_ms" }),
    published_at: integer("published_at", { mode: "timestamp_ms" }),
    external_post_id: text("external_post_id"),
    error: text("error"),
    undo_deadline: integer("undo_deadline", { mode: "timestamp_ms" }),
    ...timestamps(),
  },
  (t) => [
    index("social_posts_user_idx").on(t.user_id, t.created_at),
    index("social_posts_due_idx").on(t.status, t.scheduled_for),
  ],
);
