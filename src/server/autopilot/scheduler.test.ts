/** @vitest-environment node */
import { rmSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

const DB_FILE = `.data/autopilot-scheduler-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { migrate } = await import("drizzle-orm/libsql/migrator");
const { and, eq } = await import("drizzle-orm");
const { db } = await import("@/server/db");
const {
  autopilot_jobs,
  gmail_connections,
  social_accounts,
  social_posts,
  telegram_links,
  user_settings,
  users,
} = await import("@/server/db/schema");
const { enqueueJob } = await import("./jobs");
const { runAutopilotTick, runSchedulerTick } = await import("./scheduler");
const { saveAutopilotSettings } = await import("./settings");

const U1 = "01HAPSCH000000000000000001";
const U2 = "01HAPSCH000000000000000002";
const U3 = "01HAPSCH000000000000000003";
const U4 = "01HAPSCH000000000000000004";
const U5 = "01HAPSCH000000000000000005";

async function addUser(id: string, timeZone = "UTC") {
  await db.insert(users).values({
    id,
    email: `${id.toLowerCase()}@example.test`,
    name: id,
    created_at: new Date(),
    updated_at: new Date(),
  });
  await db.insert(user_settings).values({ id: `set-${id}`, user_id: id, timezone: timeZone });
}

async function jobsOf(userId: string, kind?: string) {
  const filters = [eq(autopilot_jobs.user_id, userId)];
  if (kind) filters.push(eq(autopilot_jobs.kind, kind));
  return db
    .select()
    .from(autopilot_jobs)
    .where(and(...filters));
}

describe("autopilot scheduler tick (ADR-146)", () => {
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./drizzle" });
    await addUser(U1, "UTC");
    await addUser(U2, "Asia/Dhaka");
    await addUser(U3, "UTC");
    await addUser(U4, "UTC");
    await addUser(U5, "UTC");
  });

  it("enqueues morning/evening digests in the user's timezone and never duplicates them", async () => {
    const early = new Date("2026-12-25T02:05:00.000Z"); // 08:05 Dhaka, 02:05 UTC
    await runSchedulerTick(early);
    expect(await jobsOf(U2, "digest.morning")).toHaveLength(1);
    expect(await jobsOf(U1, "digest.morning")).toHaveLength(0);

    const before = (await jobsOf(U2)).length;
    const repeat = await runSchedulerTick(early);
    expect(repeat.duplicates).toBeGreaterThan(0);
    expect(await jobsOf(U2)).toHaveLength(before);

    const evening = new Date("2026-12-25T21:05:00.000Z"); // 21:05 UTC, next day 03:05 Dhaka
    await runSchedulerTick(evening);
    const u1Evening = await jobsOf(U1, "digest.evening");
    expect(u1Evening).toHaveLength(1);
    expect(JSON.parse(u1Evening[0]?.payload ?? "{}")).toMatchObject({ day: "2026-12-25" });
    // A due morning slot that was missed during the day is caught up once, never duplicated.
    expect(await jobsOf(U1, "digest.morning")).toHaveLength(1);
    await runSchedulerTick(evening);
    expect(await jobsOf(U1, "digest.evening")).toHaveLength(1);

    const nextDhakaMorning = new Date("2026-12-26T02:05:00.000Z");
    await runSchedulerTick(nextDhakaMorning);
    expect(await jobsOf(U2, "digest.morning")).toHaveLength(2);
  });

  it("skips paused users at schedule time and cancels their queued jobs at run time", async () => {
    await saveAutopilotSettings(U1, { killSwitch: true });
    const beforeMorning = (await jobsOf(U1, "digest.morning")).length;
    const before = (await jobsOf(U1)).length;
    await runSchedulerTick(new Date("2026-12-26T09:00:00.000Z"));
    // U1's new day morning is due at 08:00 UTC, but the kill switch stops it.
    expect(await jobsOf(U1, "digest.morning")).toHaveLength(beforeMorning);
    expect((await jobsOf(U1)).length).toBe(before);

    const now = new Date("2026-12-26T09:01:00.000Z");
    const job = await enqueueJob(U1, { kind: "test.pause", runAt: now });
    let called = false;
    const tick = await runAutopilotTick({
      now,
      handlers: {
        "test.pause": async () => {
          called = true;
        },
        "digest.morning": async () => {},
        "digest.evening": async () => {},
        "reminders.telegram": async () => {},
        "email.triage": async () => {},
        "social.publish": async () => {},
      },
    });
    expect(called).toBe(false);
    const mine = tick.results.find((row) => row.jobId === job?.id);
    expect(mine).toMatchObject({ status: "cancelled", error: "kill switch" });
    await saveAutopilotSettings(U1, { killSwitch: false });
  });

  it("schedules Telegram reminders only for linked users, once per bucket", async () => {
    await db.insert(telegram_links).values({
      id: "tg-link-3",
      user_id: U3,
      chat_id: "chat-3",
      linked_at: new Date(),
    });
    const now = new Date("2026-12-25T10:00:00.000Z");
    await runSchedulerTick(now);
    const first = await jobsOf(U3, "reminders.telegram");
    expect(first).toHaveLength(1);
    expect(first[0]?.dedupe_key).toContain("auto:reminders:");
    await runSchedulerTick(now);
    expect(await jobsOf(U3, "reminders.telegram")).toHaveLength(1);
    await runSchedulerTick(new Date(now.getTime() + 5 * 60_000));
    expect(await jobsOf(U3, "reminders.telegram")).toHaveLength(2);
    // Users without a Telegram link do not get reminder jobs.
    expect(await jobsOf(U2, "reminders.telegram")).toHaveLength(0);
  });

  it("schedules email triage only when Gmail is connected, once per 15-minute bucket", async () => {
    await db.insert(gmail_connections).values({
      id: "gmail-conn-4",
      user_id: U4,
      email: "user4@gmail.example.test",
      access_token_encrypted: "v1.enc",
      scopes: "gmail.readonly",
    });
    const now = new Date("2026-12-25T10:07:00.000Z");
    await runSchedulerTick(now);
    expect(await jobsOf(U4, "email.triage")).toHaveLength(1);
    await runSchedulerTick(new Date(now.getTime() + 60_000));
    expect(await jobsOf(U4, "email.triage")).toHaveLength(1);
    await runSchedulerTick(new Date(now.getTime() + 15 * 60_000));
    expect(await jobsOf(U4, "email.triage")).toHaveLength(2);
    expect(await jobsOf(U2, "email.triage")).toHaveLength(0);
  });

  it("schedules due social posts once and respects the social publish pause", async () => {
    const now = new Date("2026-12-25T10:20:00.000Z");
    await db.insert(social_accounts).values({
      id: "acct-5",
      user_id: U5,
      provider: "x",
      external_id: "ext-5",
      handle: "@five",
      access_token_encrypted: "v1.enc",
    });
    await db.insert(social_posts).values({
      id: "post-5a",
      user_id: U5,
      account_id: "acct-5",
      body: "hello world",
      template_key: "weekly",
      status: "scheduled",
      scheduled_for: new Date(now.getTime() - 60_000),
    });
    await runSchedulerTick(now);
    const jobs = await jobsOf(U5, "social.publish");
    expect(jobs).toHaveLength(1);
    expect(JSON.parse(jobs[0]?.payload ?? "{}")).toMatchObject({ postId: "post-5a" });
    await runSchedulerTick(now);
    expect(await jobsOf(U5, "social.publish")).toHaveLength(1);

    await saveAutopilotSettings(U5, { socialPublishEnabled: false });
    await db.insert(social_posts).values({
      id: "post-5b",
      user_id: U5,
      account_id: "acct-5",
      body: "second",
      template_key: "weekly",
      status: "scheduled",
      scheduled_for: new Date(now.getTime() - 60_000),
    });
    await runSchedulerTick(now);
    expect(await jobsOf(U5, "social.publish")).toHaveLength(1);
  });
});
