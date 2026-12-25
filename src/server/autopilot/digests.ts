import { env } from "@/env";
import { dayKeyInTimeZone } from "@/lib/timezone";
import { recordExecutedAction } from "@/server/autopilot/actions";
import { getAutopilotSettings } from "@/server/autopilot/settings";
import { getDailyBrief } from "@/server/boards/brief";
import { getCalendar } from "@/server/calendar";
import { completedDailySeries } from "@/server/dashboard/completion";
import { listHabits } from "@/server/habits";
import { createNotification, sweepNotifications } from "@/server/notifications";
import { getTimeZone } from "@/server/settings";
import { getTelegramLink, notifyUserTelegram } from "@/server/telegram";

/**
 * Morning brief, evening review and Telegram reminders (ADR-149). Content is built from the live
 * services (daily brief, calendar, habits, completed series) — measured counts and real titles,
 * never invented facts. Delivery is idempotent per local day via notification + action dedupe keys.
 */

export interface DigestContent {
  day: string;
  title: string;
  text: string;
  counts: {
    overdue: number;
    dueToday: number;
    open: number;
    completedToday: number;
    habitsDone: number;
    habitsTotal: number;
    calendarEvents: number;
  };
}

const appUrl = (path: string): string => {
  const origin = env.NEXT_PUBLIC_APP_URL ?? env.BETTER_AUTH_URL ?? "http://localhost:3000";
  return `${origin.replace(/\/$/u, "")}${path.startsWith("/") ? path : `/${path}`}`;
};

export async function buildMorningBrief(
  userId: string,
  now: Date = new Date(),
  timeZoneOverride?: string,
): Promise<DigestContent> {
  const timeZone = timeZoneOverride ?? (await getTimeZone(userId));
  const day = dayKeyInTimeZone(now, timeZone);
  const [brief, events, habits] = await Promise.all([
    getDailyBrief(userId, now, timeZone),
    getCalendar(userId, { from: day, to: day }, timeZone),
    listHabits(userId, day),
  ]);
  const habitsDone = habits.filter((habit) => habit.value > 0).length;

  const lines: string[] = [
    `Good morning — ${day}`,
    `Tasks: ${brief.overdue.length} overdue, ${brief.dueToday.length} due today, ${brief.openCards} open.`,
  ];
  if (brief.top.length > 0) {
    lines.push("Top first steps:");
    brief.top.forEach((card, index) => lines.push(`${index + 1}. ${card.title}`));
  }
  if (events.length > 0) {
    lines.push(`Calendar today (${events.length}):`);
    for (const event of events.slice(0, 8)) {
      lines.push(`- ${event.time ?? "all day"} ${event.title}`);
    }
  } else {
    lines.push("Calendar today: nothing scheduled.");
  }
  if (habits.length > 0) lines.push(`Habits: ${habitsDone}/${habits.length} done today.`);
  lines.push(`Open LifeOS: ${appUrl("/dashboard")}`);

  return {
    day,
    title: `Morning brief · ${day}`,
    text: lines.join("\n"),
    counts: {
      overdue: brief.overdue.length,
      dueToday: brief.dueToday.length,
      open: brief.openCards,
      completedToday: 0,
      habitsDone,
      habitsTotal: habits.length,
      calendarEvents: events.length,
    },
  };
}

export async function buildEveningReview(
  userId: string,
  now: Date = new Date(),
  timeZoneOverride?: string,
): Promise<DigestContent> {
  const timeZone = timeZoneOverride ?? (await getTimeZone(userId));
  const day = dayKeyInTimeZone(now, timeZone);
  const [brief, habits, completed] = await Promise.all([
    getDailyBrief(userId, now, timeZone),
    listHabits(userId, day),
    completedDailySeries(userId, 1, now, timeZone),
  ]);
  const habitsDone = habits.filter((habit) => habit.value > 0).length;
  const today = completed.at(-1) ?? { day, count: 0, minutes: 0 };

  const lines: string[] = [
    `Evening review — ${day}`,
    `Done today: ${today.count} card${today.count === 1 ? "" : "s"} (${today.minutes} min estimated).`,
    `Still open: ${brief.openCards} (${brief.overdue.length} overdue, ${brief.dueToday.length} due today).`,
  ];
  if (habits.length > 0) lines.push(`Habits kept today: ${habitsDone}/${habits.length}.`);
  if (brief.top.length > 0) {
    lines.push("First steps for tomorrow:");
    brief.top.forEach((card, index) => lines.push(`${index + 1}. ${card.title}`));
  } else {
    lines.push("Nothing open — pick tomorrow's priorities.");
  }
  lines.push(`Open LifeOS: ${appUrl("/dashboard")}`);

  return {
    day,
    title: `Evening review · ${day}`,
    text: lines.join("\n"),
    counts: {
      overdue: brief.overdue.length,
      dueToday: brief.dueToday.length,
      open: brief.openCards,
      completedToday: today.count,
      habitsDone,
      habitsTotal: habits.length,
      calendarEvents: 0,
    },
  };
}

export interface DigestDelivery {
  delivered: boolean;
  duplicate: boolean;
  skipped?: string;
  channel: "telegram" | "in_app" | "none";
  sendOk?: boolean;
  day: string;
  text: string;
}

async function deliverDigest(
  userId: string,
  kind: "morning" | "evening",
  content: DigestContent,
  now: Date,
): Promise<DigestDelivery> {
  const created = await createNotification(userId, {
    kind: "system",
    title: content.title,
    body: content.text,
    href: "/autopilot",
    dedupeKey: `autopilot:${kind}:${content.day}`,
  });
  if (!created) {
    return {
      delivered: false,
      duplicate: true,
      channel: "none",
      day: content.day,
      text: content.text,
    };
  }

  let channel: "telegram" | "in_app" = "in_app";
  let sendOk: boolean | undefined;
  const link = await getTelegramLink(userId);
  if (link) {
    const sent = await notifyUserTelegram(userId, content.text, now);
    sendOk = sent.ok;
    if (sent.ok) channel = "telegram";
    if (sent.skipped === "not_linked") sendOk = undefined;
  }

  await recordExecutedAction(userId, {
    action: "data.summarize",
    source: "scheduler",
    summary: `${content.title} delivered`,
    payload: { kind, day: content.day, channel },
    result: { channel, sendOk: sendOk ?? null, counts: content.counts },
    dedupeKey: `autopilot:digest:${kind}:${content.day}`,
    now,
  });

  return {
    delivered: true,
    duplicate: false,
    channel,
    ...(sendOk === undefined ? {} : { sendOk }),
    day: content.day,
    text: content.text,
  };
}

export async function deliverMorningBrief(
  userId: string,
  now: Date = new Date(),
): Promise<DigestDelivery> {
  const settings = await getAutopilotSettings(userId);
  if (!settings.morningBriefEnabled) {
    return {
      delivered: false,
      duplicate: false,
      skipped: "morning brief disabled",
      channel: "none",
      day: dayKeyInTimeZone(now, await getTimeZone(userId)),
      text: "",
    };
  }
  const content = await buildMorningBrief(userId, now);
  return deliverDigest(userId, "morning", content, now);
}

export async function deliverEveningReview(
  userId: string,
  now: Date = new Date(),
): Promise<DigestDelivery> {
  const settings = await getAutopilotSettings(userId);
  if (!settings.eveningReviewEnabled) {
    return {
      delivered: false,
      duplicate: false,
      skipped: "evening review disabled",
      channel: "none",
      day: dayKeyInTimeZone(now, await getTimeZone(userId)),
      text: "",
    };
  }
  const content = await buildEveningReview(userId, now);
  return deliverDigest(userId, "evening", content, now);
}

export interface ReminderDelivery {
  skipped?: string;
  created: number;
  telegramSent: number;
}

/**
 * Push due reminders through the notification sweep and Telegram in one pass. The sweep marks
 * each reminder sent after the hook runs, so a retry cannot double-deliver (ADR-149).
 */
export async function deliverDueReminders(
  userId: string,
  now: Date = new Date(),
): Promise<ReminderDelivery> {
  const settings = await getAutopilotSettings(userId);
  if (!settings.remindersEnabled)
    return { skipped: "reminders disabled", created: 0, telegramSent: 0 };
  const link = await getTelegramLink(userId);
  if (!link) return { skipped: "telegram not linked", created: 0, telegramSent: 0 };

  const timeZone = await getTimeZone(userId);
  let telegramSent = 0;
  const created = await sweepNotifications(userId, now, timeZone, {
    onReminder: async (reminder) => {
      const sent = await notifyUserTelegram(
        userId,
        `Reminder: ${reminder.title}\nOpen: ${appUrl(reminder.href)}`,
        now,
      );
      if (sent.ok) telegramSent += 1;
    },
  });
  return { created, telegramSent };
}
