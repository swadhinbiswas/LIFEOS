/**
 * Autopilot configuration (ADR-146…152). Pure constants only — no env import, so client
 * components and the policy module can share labels/limits without pulling the server env.
 */

export const AUTOPILOT_DEFAULTS = {
  enabled: true,
  killSwitch: false,
  morningBriefEnabled: true,
  morningBriefTime: "08:00",
  eveningReviewEnabled: true,
  eveningReviewTime: "21:00",
  emailTriageEnabled: true,
  remindersEnabled: true,
  socialPublishEnabled: true,
  dailySendCap: 10,
  dailyPublishCap: 5,
  dailyAiBudgetMicros: 1_000_000,
  dailyAiRuns: 100,
  undoWindowMinutes: 15,
} as const;

/** Job queue defaults (ADR-146). */
export const AUTOPILOT_QUEUE = {
  maxAttempts: 3,
  /** Seconds before the next attempt after failure 1, 2, … */
  retryBackoffSeconds: [60, 300, 1_800] as const,
  /** A running row older than this is considered abandoned and is reclaimed. */
  staleLockMs: 10 * 60 * 1000,
  claimBatch: 20,
} as const;

/** Schedule cadence for the idempotent tick (ADR-146/149). */
export const AUTOPILOT_SCHEDULE = {
  /** Email triage runs every 15 minutes when Gmail is connected. */
  emailTriageMinutes: 15,
  /** Reminder/calendar push every 5 minutes. */
  remindersMinutes: 5,
} as const;

/** Digest/reminder job kinds registered by the handlers map. */
export const AUTOPILOT_JOB_KINDS = [
  "digest.morning",
  "digest.evening",
  "reminders.telegram",
  "email.triage",
  "social.publish",
] as const;
export type AutopilotJobKind = (typeof AUTOPILOT_JOB_KINDS)[number];

/** Shared `HH:MM` validation used by settings schemas. */
export const CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/u;
