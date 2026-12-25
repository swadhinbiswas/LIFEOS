/** @vitest-environment node */
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

const DB_FILE = `.data/autopilot-pipeline-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { migrate } = await import("drizzle-orm/libsql/migrator");
const { eq } = await import("drizzle-orm");
const { db } = await import("@/server/db");
const { createTask } = await import("@/server/api/v1/cards");
const { autopilot_jobs, notifications, users } = await import("@/server/db/schema");
const { createTelegramLinkCode, consumeTelegramLinkCode } = await import("@/server/telegram");
const { getAutopilotDashboard } = await import("./dashboard");
const { jobHandlers } = await import("./handlers");
const { enqueueJob, processDueJobs } = await import("./jobs");
const { runAutopilotTick } = await import("./scheduler");
const { saveAutopilotSettings } = await import("./settings");

const USER = "01HPIPE00000000000000000001";
const CHAT = `pipeline-chat-${process.pid}`;
const NOW = new Date("2026-12-25T09:00:00.000Z");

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

describe("autopilot pipeline and dashboard (ADR-146/149/151)", () => {
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./drizzle" });
    await db.insert(users).values({
      id: USER,
      email: "pipeline@example.test",
      name: "Pipeline User",
      created_at: new Date(),
      updated_at: new Date(),
    });
    await createTask(USER, {
      title: "Pipeline task",
      dueAt: new Date("2026-12-25T12:00:00.000Z"),
    });
    await saveAutopilotSettings(USER, {
      morningBriefTime: "00:00",
      eveningReviewEnabled: false,
      emailTriageEnabled: false,
      remindersEnabled: false,
    });
    const code = await createTelegramLinkCode(USER, NOW);
    await consumeTelegramLinkCode(code.code, CHAT, "pipeline", NOW);
    await db.insert(autopilot_jobs).values({
      id: "old-dead-job",
      user_id: USER,
      kind: "test.old",
      status: "dead",
      attempts: 3,
      max_attempts: 3,
      run_at: new Date("2026-10-01T00:00:00.000Z"),
      finished_at: new Date("2026-10-01T00:05:00.000Z"),
      created_at: new Date("2026-10-01T00:00:00.000Z"),
      updated_at: new Date("2026-10-01T00:05:00.000Z"),
    });
  });

  it("runs a tick end to end: scheduler enqueues, handler runs, Telegram mock receives, dedupe works", async () => {
    const before = outboxTexts(CHAT).length;
    const first = await runAutopilotTick({ now: NOW, handlers: jobHandlers(), workerId: "test" });
    expect(first.disabled).toBe(false);
    expect(first.scheduled).toBeGreaterThanOrEqual(1);
    const digest = first.results.find((result) => result.kind === "digest.morning");
    expect(digest).toMatchObject({ status: "succeeded" });
    expect(outboxTexts(CHAT).length).toBe(before + 1);
    expect(outboxTexts(CHAT).some((text) => text.includes("Pipeline task"))).toBe(true);

    const rows = await db.select().from(notifications).where(eq(notifications.user_id, USER));
    expect(rows.some((row) => row.title.startsWith("Morning brief"))).toBe(true);
    // UTC minute 0 tick also prunes terminal jobs older than 30 days (ADR-159).
    const oldJob = await db
      .select()
      .from(autopilot_jobs)
      .where(eq(autopilot_jobs.id, "old-dead-job"));
    expect(oldJob).toHaveLength(0);

    const second = await runAutopilotTick({ now: NOW, handlers: jobHandlers(), workerId: "test" });
    expect(second.results.filter((result) => result.kind === "digest.morning")).toHaveLength(0);
    expect(outboxTexts(CHAT).length).toBe(before + 1);
  });

  it("skips email.triage cleanly when Gmail is not connected", async () => {
    const job = await enqueueJob(USER, { kind: "email.triage", runAt: NOW });
    const results = await processDueJobs({ now: NOW, handlers: jobHandlers() });
    expect(results.find((result) => result.jobId === job?.id)).toMatchObject({
      status: "succeeded",
    });
  });

  it("returns a tenant-scoped dashboard read model with limits, activity and no secrets", async () => {
    const dashboard = await getAutopilotDashboard(USER, NOW);
    expect(dashboard.settings.allowedRecipients).toEqual([]);
    expect(dashboard.telegram?.linked).toBe(true);
    expect(dashboard.usage.dailyLimits.runs).toBeGreaterThan(0);
    expect(dashboard.activity.length).toBeGreaterThan(0);
    expect(dashboard.approvalQueue).toEqual([]);
    const serialized = JSON.stringify(dashboard);
    expect(serialized).not.toContain("access_token");
    expect(serialized).not.toContain("encrypted");
    expect(serialized).not.toContain(CHAT);

    const other = "01HPIPE00000000000000000002";
    await db.insert(users).values({
      id: other,
      email: "pipeline-other@example.test",
      name: "Other",
      created_at: new Date(),
      updated_at: new Date(),
    });
    const otherDashboard = await getAutopilotDashboard(other, NOW);
    expect(otherDashboard.approvalQueue).toEqual([]);
    expect(otherDashboard.activity).toEqual([]);
    expect(otherDashboard.telegram).toBeNull();
  });
});
