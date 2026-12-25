/** @vitest-environment node */
import { rmSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

const DB_FILE = `.data/autopilot-actions-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { migrate } = await import("drizzle-orm/libsql/migrator");
const { db } = await import("@/server/db");
const { users } = await import("@/server/db/schema");
const {
  evaluateAndRecordAction,
  getAction,
  listApprovalQueue,
  listAutopilotActivity,
  markActionExecuted,
  markActionUndone,
  recordExecutedAction,
  rejectAction,
  usageForPolicy,
} = await import("./actions");
const { approveAutopilotAction } = await import("./execute");
const { saveAutopilotSettings } = await import("./settings");

const USER = "01HACTIONS00000000000000001";
const OTHER = "01HACTIONS00000000000000002";
const NOW = new Date("2026-12-25T09:00:00.000Z");

describe("policy actions and approval queue (ADR-147)", () => {
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./drizzle" });
    await db.insert(users).values(
      [USER, OTHER].map((id) => ({
        id,
        email: `${id.toLowerCase()}@example.test`,
        name: id,
        created_at: new Date(),
        updated_at: new Date(),
      })),
    );
    await saveAutopilotSettings(USER, {
      allowedRecipients: ["boss@example.test"],
      allowedTemplates: ["intro"],
      allowedAccounts: ["acct-1"],
      dailySendCap: 1,
      dailyPublishCap: 1,
      undoWindowMinutes: 15,
    });
  });

  it("auto actions can execute immediately", async () => {
    const result = await evaluateAndRecordAction(USER, {
      action: "task.create",
      source: "gmail",
      summary: "Create task from email",
      dedupeKey: "dedupe:task:1",
      now: NOW,
    });
    expect(result).toMatchObject({ created: true, mayExecute: true });
    expect(result.row).toMatchObject({ classification: "auto", status: "approved" });
    const repeat = await evaluateAndRecordAction(USER, {
      action: "task.create",
      source: "gmail",
      summary: "Create task from email",
      dedupeKey: "dedupe:task:1",
      now: NOW,
    });
    expect(repeat).toMatchObject({ created: false, mayExecute: false });
    expect(repeat.row.id).toBe(result.row.id);
  });

  it("allowlisted limited actions are allowed, counted, and then capped into the queue", async () => {
    const first = await evaluateAndRecordAction(USER, {
      action: "email.send",
      source: "gmail",
      summary: "Intro to boss",
      templateKey: "intro",
      recipient: "boss@example.test",
      dedupeKey: "dedupe:send:1",
      now: NOW,
    });
    expect(first).toMatchObject({ created: true, mayExecute: true });
    expect(first.row).toMatchObject({ classification: "limited", status: "approved" });
    expect((await usageForPolicy(USER, NOW, "UTC")).sendsToday).toBe(0);

    const executed = await markActionExecuted(USER, first.row.id, {
      now: NOW,
      result: { ok: true },
    });
    expect(executed?.status).toBe("executed");
    expect((await usageForPolicy(USER, NOW, "UTC")).sendsToday).toBe(1);

    // Cap is 1: the next otherwise-allowlisted send queues rather than running.
    const second = await evaluateAndRecordAction(USER, {
      action: "email.send",
      source: "gmail",
      summary: "Second intro to boss",
      templateKey: "intro",
      recipient: "boss@example.test",
      dedupeKey: "dedupe:send:2",
      now: NOW,
    });
    expect(second).toMatchObject({ created: true, mayExecute: false });
    expect(second.row).toMatchObject({
      classification: "queue",
      status: "awaiting_approval",
      reason: "daily send cap reached",
    });
  });

  it("queues new recipients, payments, deletions and unknown actions without blocking", async () => {
    const newRecipient = await evaluateAndRecordAction(USER, {
      action: "email.send",
      source: "gmail",
      summary: "Cold email",
      templateKey: "intro",
      recipient: "stranger@example.test",
      dedupeKey: "dedupe:send:new",
      now: NOW,
      timeZone: "UTC",
    });
    expect(newRecipient.row).toMatchObject({
      classification: "queue",
      status: "awaiting_approval",
      reason: "new recipient is not allowlisted",
    });

    for (const action of ["payment.create", "data.delete", "job.apply", "password.change"]) {
      const result = await evaluateAndRecordAction(USER, {
        action,
        source: "manual",
        summary: `Queue ${action}`,
        dedupeKey: `dedupe:${action}`,
        now: NOW,
        timeZone: "UTC",
      });
      expect(result.row).toMatchObject({ classification: "queue", status: "awaiting_approval" });
      expect(result.mayExecute).toBe(false);
    }

    const unknown = await evaluateAndRecordAction(USER, {
      action: "unknown.magic",
      source: "manual",
      summary: "Unknown",
      dedupeKey: "dedupe:unknown",
      now: NOW,
      timeZone: "UTC",
    });
    expect(unknown.row).toMatchObject({ classification: "queue", status: "awaiting_approval" });
  });

  it("approves and rejects queued actions with audit records and tenant isolation", async () => {
    const queue = await listApprovalQueue(USER);
    expect(queue.length).toBeGreaterThanOrEqual(3);
    const target = queue.find((row) => row.action === "email.send"); // new recipient
    expect(target).toBeDefined();
    const approved = await approveAutopilotAction(USER, target?.id ?? "", { now: NOW });
    expect(approved.ok).toBe(true);
    expect((await getAction(USER, target?.id ?? ""))?.status).toBe("executed");
    expect((await getAction(USER, target?.id ?? ""))?.result).toContain("manual");

    const payment = queue.find((row) => row.action === "payment.create");
    const rejected = await rejectAction(USER, payment?.id ?? "", "no card on file", NOW);
    expect(rejected).toMatchObject({ status: "rejected", reason: "no card on file" });
    expect((await approveAutopilotAction(USER, payment?.id ?? "", { now: NOW })).ok).toBe(false);

    // Another user cannot see or approve this queue.
    expect(await listApprovalQueue(OTHER)).toEqual([]);
    expect(await approveAutopilotAction(OTHER, target?.id ?? "", { now: NOW })).toMatchObject({
      ok: false,
    });
    const activity = await listAutopilotActivity(USER, 100);
    expect(activity.some((row) => row.action.includes("approved"))).toBe(true);
    expect(await listAutopilotActivity(OTHER, 100)).toEqual([]);
  });

  it("records executed auto actions idempotently and supports undo transitions", async () => {
    const row = await recordExecutedAction(USER, {
      action: "task.create",
      source: "gmail",
      summary: "Task created",
      result: { cardId: "card-1" },
      dedupeKey: "dedupe:auto:1",
      now: NOW,
    });
    expect(row?.status).toBe("executed");
    const again = await recordExecutedAction(USER, {
      action: "task.create",
      source: "gmail",
      summary: "Task created again",
      dedupeKey: "dedupe:auto:1",
      now: NOW,
    });
    expect(again?.id).toBe(row?.id);

    const undone = await markActionUndone(USER, row?.id ?? "", NOW);
    expect(undone?.status).toBe("undone");
  });
});
