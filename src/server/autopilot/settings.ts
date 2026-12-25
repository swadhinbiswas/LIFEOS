import { eq } from "drizzle-orm";
import { z } from "zod";

import { AUTOPILOT_DEFAULTS, CLOCK_PATTERN } from "@/config/autopilot";
import { autopilotKillSwitch, env } from "@/env";
import { newId } from "@/lib/id";
import { db } from "@/server/db";
import { autopilot_settings } from "@/server/db/schema";

/**
 * Autopilot settings (ADR-151). The only writer of `autopilot_settings`; all readers resolve a
 * missing row to documented defaults (always-on, no allowlists, conservative caps) without creating
 * rows during a read.
 */

export type AutopilotSettingsRow = typeof autopilot_settings.$inferSelect;

export interface AutopilotSettings {
  enabled: boolean;
  killSwitch: boolean;
  morningBriefEnabled: boolean;
  morningBriefTime: string;
  eveningReviewEnabled: boolean;
  eveningReviewTime: string;
  emailTriageEnabled: boolean;
  remindersEnabled: boolean;
  socialPublishEnabled: boolean;
  /** Opt-in AI narration of deterministic digests (ADR-153); off by default. */
  aiDigestNarration: boolean;
  dailySendCap: number;
  dailyPublishCap: number;
  dailyAiBudgetMicros: number;
  dailyAiRuns: number;
  undoWindowMinutes: number;
  allowedRecipients: string[];
  allowedTemplates: string[];
  allowedAccounts: string[];
}

function parseArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

const clock = z.string().regex(CLOCK_PATTERN, "use HH:MM (24-hour)");
const stringArray = (maxItems: number, maxLength: number) =>
  z.array(z.string().trim().min(1).max(maxLength)).max(maxItems);

/** Partial update accepted by the dashboard form; unknown keys are stripped. */
export const autopilotSettingsPatch = z
  .object({
    enabled: z.boolean(),
    killSwitch: z.boolean(),
    morningBriefEnabled: z.boolean(),
    morningBriefTime: clock,
    eveningReviewEnabled: z.boolean(),
    eveningReviewTime: clock,
    emailTriageEnabled: z.boolean(),
    remindersEnabled: z.boolean(),
    socialPublishEnabled: z.boolean(),
    aiDigestNarration: z.boolean(),
    dailySendCap: z.number().int().min(0).max(1_000),
    dailyPublishCap: z.number().int().min(0).max(1_000),
    dailyAiBudgetMicros: z.number().int().min(0).max(1_000_000_000_000),
    dailyAiRuns: z.number().int().min(0).max(100_000),
    undoWindowMinutes: z.number().int().min(0).max(1_440),
    allowedRecipients: stringArray(200, 320),
    allowedTemplates: stringArray(100, 80),
    allowedAccounts: stringArray(100, 80),
  })
  .partial();

export type AutopilotSettingsPatch = z.infer<typeof autopilotSettingsPatch>;

export function defaultSettings(): AutopilotSettings {
  return {
    enabled: AUTOPILOT_DEFAULTS.enabled,
    killSwitch: AUTOPILOT_DEFAULTS.killSwitch,
    morningBriefEnabled: AUTOPILOT_DEFAULTS.morningBriefEnabled,
    morningBriefTime: AUTOPILOT_DEFAULTS.morningBriefTime,
    eveningReviewEnabled: AUTOPILOT_DEFAULTS.eveningReviewEnabled,
    eveningReviewTime: AUTOPILOT_DEFAULTS.eveningReviewTime,
    emailTriageEnabled: AUTOPILOT_DEFAULTS.emailTriageEnabled,
    remindersEnabled: AUTOPILOT_DEFAULTS.remindersEnabled,
    socialPublishEnabled: AUTOPILOT_DEFAULTS.socialPublishEnabled,
    aiDigestNarration: false,
    dailySendCap: AUTOPILOT_DEFAULTS.dailySendCap,
    dailyPublishCap: AUTOPILOT_DEFAULTS.dailyPublishCap,
    dailyAiBudgetMicros:
      env.AUTOPILOT_DAILY_AI_BUDGET_MICROS ?? AUTOPILOT_DEFAULTS.dailyAiBudgetMicros,
    dailyAiRuns: env.AUTOPILOT_DAILY_AI_RUNS ?? AUTOPILOT_DEFAULTS.dailyAiRuns,
    undoWindowMinutes: AUTOPILOT_DEFAULTS.undoWindowMinutes,
    allowedRecipients: [],
    allowedTemplates: [],
    allowedAccounts: [],
  };
}

/** Resolve a stored row (or its absence) to a complete settings object. */
export function resolveSettingsRow(
  row: AutopilotSettingsRow | null | undefined,
): AutopilotSettings {
  if (!row) return defaultSettings();
  const defaults = defaultSettings();
  return {
    enabled: row.enabled,
    killSwitch: row.kill_switch,
    morningBriefEnabled: row.morning_brief_enabled,
    morningBriefTime: row.morning_brief_time,
    eveningReviewEnabled: row.evening_review_enabled,
    eveningReviewTime: row.evening_review_time,
    emailTriageEnabled: row.email_triage_enabled,
    remindersEnabled: row.reminders_enabled,
    socialPublishEnabled: row.social_publish_enabled,
    aiDigestNarration: row.ai_digest_narration,
    dailySendCap: row.daily_send_cap,
    dailyPublishCap: row.daily_publish_cap,
    // A row written under old env defaults still gets a sane value; 0 disables the ceiling.
    dailyAiBudgetMicros: row.daily_ai_budget_micros ?? defaults.dailyAiBudgetMicros,
    dailyAiRuns: row.daily_ai_runs ?? defaults.dailyAiRuns,
    undoWindowMinutes: row.undo_window_minutes,
    allowedRecipients: parseArray(row.allowed_recipients),
    allowedTemplates: parseArray(row.allowed_templates),
    allowedAccounts: parseArray(row.allowed_accounts),
  };
}

export async function getAutopilotSettings(userId: string): Promise<AutopilotSettings> {
  const [row] = await db
    .select()
    .from(autopilot_settings)
    .where(eq(autopilot_settings.user_id, userId))
    .limit(1);
  return resolveSettingsRow(row);
}

function toRowValues(userId: string, settings: AutopilotSettings) {
  return {
    id: newId(),
    user_id: userId,
    enabled: settings.enabled,
    kill_switch: settings.killSwitch,
    morning_brief_enabled: settings.morningBriefEnabled,
    morning_brief_time: settings.morningBriefTime,
    evening_review_enabled: settings.eveningReviewEnabled,
    evening_review_time: settings.eveningReviewTime,
    email_triage_enabled: settings.emailTriageEnabled,
    reminders_enabled: settings.remindersEnabled,
    social_publish_enabled: settings.socialPublishEnabled,
    ai_digest_narration: settings.aiDigestNarration,
    daily_send_cap: settings.dailySendCap,
    daily_publish_cap: settings.dailyPublishCap,
    daily_ai_budget_micros: settings.dailyAiBudgetMicros,
    daily_ai_runs: settings.dailyAiRuns,
    undo_window_minutes: settings.undoWindowMinutes,
    allowed_recipients: JSON.stringify(settings.allowedRecipients),
    allowed_templates: JSON.stringify(settings.allowedTemplates),
    allowed_accounts: JSON.stringify(settings.allowedAccounts),
  };
}

export async function saveAutopilotSettings(
  userId: string,
  patch: AutopilotSettingsPatch,
): Promise<AutopilotSettings> {
  const parsed = autopilotSettingsPatch.parse(patch);
  const current = await getAutopilotSettings(userId);
  const next: AutopilotSettings = { ...current, ...parsed };
  const values = toRowValues(userId, next);
  await db
    .insert(autopilot_settings)
    .values(values)
    .onConflictDoUpdate({
      target: autopilot_settings.user_id,
      set: {
        enabled: next.enabled,
        kill_switch: next.killSwitch,
        morning_brief_enabled: next.morningBriefEnabled,
        morning_brief_time: next.morningBriefTime,
        evening_review_enabled: next.eveningReviewEnabled,
        evening_review_time: next.eveningReviewTime,
        email_triage_enabled: next.emailTriageEnabled,
        reminders_enabled: next.remindersEnabled,
        social_publish_enabled: next.socialPublishEnabled,
        ai_digest_narration: next.aiDigestNarration,
        daily_send_cap: next.dailySendCap,
        daily_publish_cap: next.dailyPublishCap,
        daily_ai_budget_micros: next.dailyAiBudgetMicros,
        daily_ai_runs: next.dailyAiRuns,
        undo_window_minutes: next.undoWindowMinutes,
        allowed_recipients: JSON.stringify(next.allowedRecipients),
        allowed_templates: JSON.stringify(next.allowedTemplates),
        allowed_accounts: JSON.stringify(next.allowedAccounts),
        updated_at: new Date(),
      },
    });
  return next;
}

export async function setKillSwitch(userId: string, value: boolean): Promise<AutopilotSettings> {
  // Resuming from either the kill switch or a disabled flag re-enables autopilot; pausing only
  // flips the emergency stop so the user's enabled preference is restored on resume.
  if (value) return saveAutopilotSettings(userId, { killSwitch: true });
  return saveAutopilotSettings(userId, { killSwitch: false, enabled: true });
}

export function globalKillSwitchOn(): boolean {
  return autopilotKillSwitch;
}

/** Effective pause state: global operator stop, per-user kill switch, or disabled. */
export function isPaused(settings: AutopilotSettings): boolean {
  return autopilotKillSwitch || settings.killSwitch || !settings.enabled;
}
