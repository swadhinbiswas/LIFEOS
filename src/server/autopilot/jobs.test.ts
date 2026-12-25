/** @vitest-environment node */
import { rmSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

// Own database per process (ADR-029); assignment precedes any env/db import.
const DB_FILE = `.data/autopilot-jobs-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { migrate } = await import("drizzle-orm/libsql/migrator");
const { eq } = await import("drizzle-orm");
const { db } = await import("@/server/db");
const { autopilot_jobs, users } = await import("@/server/db/schema");
const { claimDueJobs, enqueueJob, listJobLogs, listJobs, processDueJobs, pruneFinishedJobs } =
  await import("./jobs");

const USER = "01HAPJOB000000000000000001";
const OTHER = "01HAPJOB000000000000000002";

async function jobRow(id: string) {
  const [row] = await db.select().from(autopilot_jobs).where(eq(autopilot_jobs.id, id));
  return row;
}

describe("autopilot job queue (ADR-146)", () => {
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
  });

  it("enqueues once per dedupe key, runs with logs and marks success", async () => {
    const now = new Date("2026-12-25T10:00:00.000Z");
    const first = await enqueueJob(USER, {
      kind: "test.ok",
      payload: { n: 7 },
      dedupeKey: "dedupe:ok",
      runAt: now,
    });
    expect(first).not.toBeNull();
    expect(
      await enqueueJob(USER, {
        kind: "test.ok",
        payload: { n: 7 },
        dedupeKey: "dedupe:ok",
        runAt: now,
      }),
    ).toBeNull();

    let seen: Record<string, unknown> | null = null;
    const results = await processDueJobs({
      now,
      workerId: "test-worker",
      handlers: {
        "test.ok": async (ctx) => {
          seen = ctx.payload;
          await ctx.log("info", "ran the handler", { n: 7 });
          return { note: "handler finished" };
        },
      },
    });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ status: "succeeded", kind: "test.ok" });
    expect(seen).toEqual({ n: 7 });

    const row = await jobRow(first?.id ?? "");
    expect(row).toMatchObject({ status: "succeeded", attempts: 1, locked_by: null });
    expect(row?.finished_at).toBeInstanceOf(Date);
    const logs = await listJobLogs(USER, { jobId: first?.id });
    expect(logs.map((log) => log.message)).toEqual(
      expect.arrayContaining(["ran the handler", "handler finished"]),
    );
  });

  it("retries with exponential backoff and goes dead after max attempts", async () => {
    const base = new Date("2026-12-25T11:00:00.000Z");
    const job = await enqueueJob(USER, {
      kind: "test.fail",
      runAt: base,
      maxAttempts: 3,
    });
    const handlers = {
      "test.fail": async () => {
        throw new Error("boom");
      },
    };

    const first = await processDueJobs({ now: base, handlers });
    expect(first[0]).toMatchObject({ status: "retry" });
    let row = await jobRow(job?.id ?? "");
    expect(row).toMatchObject({ status: "queued", attempts: 1 });
    expect(new Date(row?.run_at ?? 0).toISOString()).toBe("2026-12-25T11:01:00.000Z");

    // Not due yet at the same instant.
    expect(await processDueJobs({ now: base, handlers })).toHaveLength(0);

    const second = await processDueJobs({
      now: new Date(base.getTime() + 61_000),
      handlers,
    });
    expect(second[0]).toMatchObject({ status: "retry" });
    row = await jobRow(job?.id ?? "");
    expect(row).toMatchObject({ status: "queued", attempts: 2 });
    expect(new Date(row?.run_at ?? 0).toISOString()).toBe("2026-12-25T11:06:01.000Z");

    const third = await processDueJobs({
      now: new Date(base.getTime() + 61_000 + 301_000),
      handlers,
    });
    expect(third[0]).toMatchObject({ status: "dead" });
    row = await jobRow(job?.id ?? "");
    expect(row).toMatchObject({ status: "dead", attempts: 3, last_error: "boom" });
    const logs = await listJobLogs(USER, { jobId: job?.id ?? "" });
    expect(logs.filter((log) => log.level === "warn")).toHaveLength(2);
    expect(logs.filter((log) => log.level === "error")).toHaveLength(1);
  });

  it("claims atomically and reclaims stale running locks", async () => {
    const now = new Date("2026-12-25T12:00:00.000Z");
    const job = await enqueueJob(USER, { kind: "test.claim", runAt: now });
    const claimed = await claimDueJobs(now, "worker-a", 10);
    expect(claimed.map((row) => row.id)).toEqual([job?.id]);
    // A second worker gets nothing while the lock is fresh.
    expect(await claimDueJobs(now, "worker-b", 10)).toEqual([]);

    const stale = new Date(now.getTime() + 11 * 60 * 1000);
    const reclaimed = await claimDueJobs(stale, "worker-b", 10);
    expect(reclaimed.map((row) => row.id)).toEqual([job?.id]);
    expect(reclaimed[0]?.attempts).toBe(2);
    expect(reclaimed[0]?.locked_by).toBe("worker-b");
  });

  it("cancels jobs for paused users without calling the handler", async () => {
    const now = new Date("2026-12-25T13:00:00.000Z");
    const job = await enqueueJob(USER, { kind: "test.paused", runAt: now });
    let called = false;
    const results = await processDueJobs({
      now,
      handlers: {
        "test.paused": async () => {
          called = true;
        },
      },
      skipUser: async () => ({ skip: true, reason: "kill switch" }),
    });
    expect(called).toBe(false);
    expect(results[0]).toMatchObject({ status: "cancelled", error: "kill switch" });
    expect((await jobRow(job?.id ?? ""))?.status).toBe("cancelled");
  });

  it("keeps jobs and logs tenant-scoped", async () => {
    const jobs = await listJobs(USER, { limit: 100 });
    expect(jobs.length).toBeGreaterThan(0);
    expect(await listJobs(OTHER)).toEqual([]);
    expect(await listJobLogs(OTHER)).toEqual([]);
  });

  it("prunes old finished jobs only", async () => {
    const now = new Date("2026-12-25T14:00:00.000Z");
    const old = await enqueueJob(USER, {
      kind: "test.old",
      runAt: new Date(now.getTime() - 40 * 24 * 60 * 60 * 1000),
    });
    await processDueJobs({
      now: new Date(now.getTime() - 40 * 24 * 60 * 60 * 1000),
      handlers: { "test.old": async () => {} },
    });
    expect(old).not.toBeNull();
    expect(await pruneFinishedJobs(now, 30)).toBeGreaterThanOrEqual(1);
    expect(await jobRow(old?.id ?? "")).toBeUndefined();
  });
});
