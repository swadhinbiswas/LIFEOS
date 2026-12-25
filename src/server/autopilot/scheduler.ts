import { and, asc, eq, isNull, lte, sql } from "drizzle-orm";

import { AUTOPILOT_SCHEDULE } from "@/config/autopilot";
import { env } from "@/env";
import { clockInTimeZone, dayKeyInTimeZone, resolveTimeZone } from "@/lib/timezone";
import { db } from "@/server/db";
import {
  autopilot_jobs,
  autopilot_settings,
  gmail_connections,
  social_posts,
  telegram_links,
  user_settings,
  users,
} from "@/server/db/schema";

import {
  enqueueJob,
  processDueJobs,
  pruneFinishedJobs,
  type JobHandlers,
  type ProcessResult,
} from "./jobs";
import { isPaused, resolveSettingsRow, type AutopilotSettings } from "./settings";

/**
 * Stateless scheduler tick (ADR-146). Every due slot is an idempotent enqueue keyed by user + day
 * or time bucket, so overlapping callers can never create a duplicate run. Paused users are skipped
 * at enqueue time and their already-queued jobs are cancelled by the worker's skip check.
 */

export interface ScheduledEnqueue {
  userId: string;
  kind: string;
  jobId: string;
}

export interface SchedulerTickResult {
  users: number;
  paused: number;
  enqueued: ScheduledEnqueue[];
  duplicates: number;
}

const toMinutes = (clock: string): number => {
  const [hour, minute] = clock.split(":").map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
};

const isDueAtOrAfter = (nowClock: string, scheduled: string): boolean =>
  toMinutes(nowClock) >= toMinutes(scheduled);

interface CandidateRow {
  userId: string;
  timeZone: string | null;
  settingsRow: typeof autopilot_settings.$inferSelect | null;
}

async function candidates(): Promise<CandidateRow[]> {
  return db
    .select({
      userId: users.id,
      timeZone: user_settings.timezone,
      settingsRow: autopilot_settings,
    })
    .from(users)
    .leftJoin(user_settings, eq(user_settings.user_id, users.id))
    .leftJoin(autopilot_settings, eq(autopilot_settings.user_id, users.id))
    .where(isNull(users.deletion_requested_at));
}

/** Enqueue every schedule slot that is due now; safe to call repeatedly. */
export async function runSchedulerTick(now: Date = new Date()): Promise<SchedulerTickResult> {
  if (env.AUTOPILOT_KILL_SWITCH) {
    return { users: 0, paused: 0, enqueued: [], duplicates: 0 };
  }

  const rows = await candidates();
  const [gmailRows, telegramRows, duePostRows] = await Promise.all([
    db
      .select({ userId: gmail_connections.user_id })
      .from(gmail_connections)
      .where(eq(gmail_connections.status, "connected")),
    db.select({ userId: telegram_links.user_id }).from(telegram_links),
    db
      .select({
        id: social_posts.id,
        userId: social_posts.user_id,
        scheduledFor: social_posts.scheduled_for,
      })
      .from(social_posts)
      .where(and(eq(social_posts.status, "scheduled"), lte(social_posts.scheduled_for, now)))
      .orderBy(asc(social_posts.scheduled_for))
      .limit(50),
  ]);
  const gmailUsers = new Set(gmailRows.map((row) => row.userId));
  const telegramUsers = new Set(telegramRows.map((row) => row.userId));

  const settingsByUser = new Map<string, AutopilotSettings>();
  const enqueued: ScheduledEnqueue[] = [];
  let duplicates = 0;
  let paused = 0;

  const schedule = async (
    userId: string,
    kind: string,
    dedupeKey: string,
    payload: Record<string, unknown> = {},
  ): Promise<void> => {
    const job = await enqueueJob(userId, { kind, payload, dedupeKey, runAt: now });
    if (job) enqueued.push({ userId, kind, jobId: job.id });
    else duplicates += 1;
  };

  for (const row of rows) {
    const settings = resolveSettingsRow(row.settingsRow);
    settingsByUser.set(row.userId, settings);
    if (isPaused(settings)) {
      paused += 1;
      continue;
    }

    const timeZone = resolveTimeZone(row.timeZone);
    const day = dayKeyInTimeZone(now, timeZone);
    const clock = clockInTimeZone(now, timeZone);

    if (settings.morningBriefEnabled && isDueAtOrAfter(clock, settings.morningBriefTime)) {
      await schedule(row.userId, "digest.morning", `auto:morning:${day}`, { day });
    }
    if (settings.eveningReviewEnabled && isDueAtOrAfter(clock, settings.eveningReviewTime)) {
      await schedule(row.userId, "digest.evening", `auto:evening:${day}`, { day });
    }
    if (settings.remindersEnabled && telegramUsers.has(row.userId)) {
      const bucket = Math.floor(now.getTime() / (AUTOPILOT_SCHEDULE.remindersMinutes * 60_000));
      await schedule(row.userId, "reminders.telegram", `auto:reminders:${bucket}`);
    }
    if (settings.emailTriageEnabled && gmailUsers.has(row.userId)) {
      const bucket = Math.floor(now.getTime() / (AUTOPILOT_SCHEDULE.emailTriageMinutes * 60_000));
      await schedule(row.userId, "email.triage", `auto:email:${bucket}`);
    }
  }

  for (const post of duePostRows) {
    const settings =
      settingsByUser.get(post.userId) ??
      resolveSettingsRow(
        (
          await db
            .select()
            .from(autopilot_settings)
            .where(eq(autopilot_settings.user_id, post.userId))
            .limit(1)
        )[0],
      );
    if (isPaused(settings) || !settings.socialPublishEnabled) {
      if (!settingsByUser.has(post.userId)) paused += 1;
      continue;
    }
    const scheduledMs = post.scheduledFor ? new Date(post.scheduledFor).getTime() : 0;
    await schedule(post.userId, "social.publish", `auto:social:${post.id}:${scheduledMs}`, {
      postId: post.id,
    });
  }

  return { users: rows.length, paused, enqueued, duplicates };
}

export interface TickOptions {
  now?: Date;
  workerId?: string;
  limit?: number;
  handlers: JobHandlers;
  timeoutMs?: number;
}

export interface TickResult {
  disabled: boolean;
  scheduled: number;
  enqueued: number;
  duplicates: number;
  results: ProcessResult[];
}

/**
 * One complete autopilot pass: enqueue due schedules, then claim and run due jobs. Callers:
 * the `CRON_SECRET` route and the Docker worker loop. Safe to overlap.
 */
export async function runAutopilotTick(options: TickOptions): Promise<TickResult> {
  if (env.AUTOPILOT_KILL_SWITCH) {
    return { disabled: true, scheduled: 0, enqueued: 0, duplicates: 0, results: [] };
  }
  const now = options.now ?? new Date();
  const scheduled = await runSchedulerTick(now);
  const results = await processDueJobs({
    now,
    workerId: options.workerId,
    limit: options.limit,
    handlers: options.handlers,
    timeoutMs: options.timeoutMs,
    skipUser: async (userId) => {
      if (env.AUTOPILOT_KILL_SWITCH) return { skip: true, reason: "global kill switch" };
      const [row] = await db
        .select()
        .from(autopilot_settings)
        .where(eq(autopilot_settings.user_id, userId))
        .limit(1);
      const settings = resolveSettingsRow(row);
      if (isPaused(settings)) {
        return {
          skip: true,
          reason: settings.killSwitch ? "kill switch" : "autopilot disabled",
        };
      }
      return { skip: false };
    },
  });

  // Once an hour (UTC minute 0) prune terminal jobs/logs older than 30 days so the queue tables
  // stay bounded; cleanup is best-effort and never blocks the tick (ADR-159).
  if (now.getUTCMinutes() === 0) {
    try {
      await pruneFinishedJobs(now, 30);
    } catch {
      // Cleanup must not turn a healthy autopilot tick into a failed one.
    }
  }

  return {
    disabled: false,
    scheduled: scheduled.enqueued.length,
    enqueued: scheduled.enqueued.length,
    duplicates: scheduled.duplicates,
    results,
  };
}

/** Count queued/running jobs per user for the dashboard (one indexed aggregate). */
export async function queueDepth(userId: string): Promise<{ queued: number; running: number }> {
  const [row] = await db
    .select({
      queued: sql<number>`coalesce(sum(case when ${autopilot_jobs.status} = 'queued' then 1 else 0 end), 0)`,
      running: sql<number>`coalesce(sum(case when ${autopilot_jobs.status} = 'running' then 1 else 0 end), 0)`,
    })
    .from(autopilot_jobs)
    .where(eq(autopilot_jobs.user_id, userId));
  return { queued: Number(row?.queued ?? 0), running: Number(row?.running ?? 0) };
}
