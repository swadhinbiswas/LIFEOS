/** @vitest-environment node */
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

const DB_FILE = `.data/autopilot-digests-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { migrate } = await import("drizzle-orm/libsql/migrator");
const { eq } = await import("drizzle-orm");
const { db } = await import("@/server/db");
const { autopilot_actions, notifications, users } = await import("@/server/db/schema");
const { createTask } = await import("@/server/api/v1/cards");
const { ensureSystemTasksBoard, getBoard, moveCard } = await import("@/server/boards");
const { createHabit, setHabitLog } = await import("@/server/habits");
const { setReminder } = await import("@/server/reminders");
const { dayKeyInTimeZone, shiftDayKey } = await import("@/lib/timezone");
const { createTelegramLinkCode, consumeTelegramLinkCode } = await import("@/server/telegram");
const { buildMorningBrief, deliverDueReminders, deliverEveningReview, deliverMorningBrief } =
  await import("./digests");

const USER = "01HDIGEST000000000000000001";
const QUIET = "01HDIGEST000000000000000002";
const CHAT = `digest-chat-${process.pid}`;

function outboxTexts(chatId: string): string[] {
  const dir = join(process.cwd(), ".data", "telegram-outbox");
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => {
        try {
          return JSON.parse(readFileSync(join(dir, name), "utf8")) as {
            chatId: string;
            text: string;
          };
        } catch {
          return null;
        }
      })
      .filter((row): row is { chatId: string; text: string } =>
        Boolean(row && row.chatId === chatId),
      )
      .map((row) => row.text);
  } catch {
    return [];
  }
}

describe("morning brief, evening review and reminders (ADR-149)", () => {
  const now = new Date();
  const day = dayKeyInTimeZone(now, "UTC");

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./drizzle" });
    await db.insert(users).values(
      [USER, QUIET].map((id) => ({
        id,
        email: `${id.toLowerCase()}@example.test`,
        name: id,
        created_at: new Date(),
        updated_at: new Date(),
      })),
    );

    await createTask(USER, {
      title: "Overdue report",
      dueAt: new Date(`${shiftDayKey(day, -2)}T12:00:00.000Z`),
    });
    await createTask(USER, {
      title: "Today report",
      dueAt: new Date(`${day}T12:00:00.000Z`),
    });
    const done = await createTask(USER, { title: "Done report" });
    const board = await ensureSystemTasksBoard(USER);
    const payload = await getBoard(USER, board.id);
    const doneColumn = payload.columns.find((column) => column.is_done);
    if (!doneColumn) throw new Error("system board has no done column");
    await moveCard(USER, {
      cardId: done.id,
      version: done.version,
      toColumnId: doneColumn.id,
      prevCardId: null,
      nextCardId: null,
    });

    const habit = await createHabit(USER, { name: "Stretch" });
    await setHabitLog(USER, { habitId: habit.id, date: day, value: 1 });

    const code = await createTelegramLinkCode(USER, now);
    await consumeTelegramLinkCode(code.code, CHAT, "dana", now);
  });

  it("builds a morning brief from real tasks, calendar and habits", async () => {
    const brief = await buildMorningBrief(USER, now, "UTC");
    expect(brief.day).toBe(day);
    expect(brief.counts.overdue).toBe(1);
    expect(brief.counts.dueToday).toBe(1);
    expect(brief.counts.calendarEvents).toBe(1);
    expect(brief.counts.habitsDone).toBe(1);
    expect(brief.text).toContain(`Good morning — ${day}`);
    expect(brief.text).toContain("1 overdue, 1 due today");
    expect(brief.text).toContain("Calendar today (1):");
    expect(brief.text).toContain("Today report");
    expect(brief.text).toContain("Habits: 1/1 done today.");
  });

  it("delivers the morning brief once per day over Telegram and records activity", async () => {
    const before = outboxTexts(CHAT).length;
    const first = await deliverMorningBrief(USER, now);
    expect(first).toMatchObject({ delivered: true, duplicate: false, channel: "telegram" });
    expect(first.text).toContain("1 overdue, 1 due today");
    expect(outboxTexts(CHAT).length).toBe(before + 1);
    expect(outboxTexts(CHAT).at(-1)).toContain("Calendar today (1):");

    const second = await deliverMorningBrief(USER, now);
    expect(second).toMatchObject({ delivered: false, duplicate: true });
    expect(outboxTexts(CHAT).length).toBe(before + 1);

    const rows = await db.select().from(notifications).where(eq(notifications.user_id, USER));
    expect(
      rows.filter((row) => row.kind === "system" && row.title.startsWith("Morning brief")),
    ).toHaveLength(1);
    const actions = await db
      .select()
      .from(autopilot_actions)
      .where(eq(autopilot_actions.user_id, USER));
    expect(actions.some((row) => row.summary.includes("Morning brief"))).toBe(true);
  });

  it("delivers an evening review with real completions and habits", async () => {
    const result = await deliverEveningReview(USER, now);
    expect(result).toMatchObject({ delivered: true, duplicate: false, channel: "telegram" });
    expect(result.text).toContain("Done today: 1 card");
    expect(result.text).toContain("Habits kept today: 1/1.");
    expect(result.text).toContain("Still open: 2 (1 overdue, 1 due today).");
    expect(outboxTexts(CHAT).some((text) => text.includes("Evening review"))).toBe(true);
  });

  it("pushes a due reminder once and is a no-op on the next pass", async () => {
    const card = await createTask(USER, { title: "Reminder task" });
    await setReminder(USER, {
      entityType: "card",
      entityId: card.id,
      fireAt: new Date(now.getTime() - 1_000),
    });

    const first = await deliverDueReminders(USER, now);
    expect(first.skipped).toBeUndefined();
    expect(first.telegramSent).toBe(1);
    expect(outboxTexts(CHAT).some((text) => text.includes("Reminder: Reminder task"))).toBe(true);

    const second = await deliverDueReminders(USER, now);
    expect(second.telegramSent).toBe(0);
    const rows = await db.select().from(notifications).where(eq(notifications.user_id, USER));
    expect(rows.some((row) => row.title === "reminder: Reminder task")).toBe(true);
  });

  it("skips Telegram delivery when the user has not linked a chat", async () => {
    const result = await deliverDueReminders(QUIET, now);
    expect(result).toMatchObject({ skipped: "telegram not linked", telegramSent: 0 });
  });
});
