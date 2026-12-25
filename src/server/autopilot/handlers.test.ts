/** @vitest-environment node */
import { rmSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { JobContext } from "./jobs";

const DB_FILE = `.data/autopilot-handlers-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "test-secret-0123456789abcdef";
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const mocks = vi.hoisted(() => ({
  triage: vi.fn(),
  publish: vi.fn(),
}));
vi.mock("@/server/gmail/triage", () => ({ triageGmailInbox: mocks.triage }));
vi.mock("@/server/social/posts", () => ({ publishSocialPost: mocks.publish }));

const { jobHandlers } = await import("./handlers");

const ctx = (): JobContext => ({
  job: { id: "job-1" } as JobContext["job"],
  userId: "user-1",
  payload: {},
  now: new Date("2026-12-25T10:00:00.000Z"),
  log: vi.fn(async () => {}),
});

describe("job handlers review corrections (ADR-159)", () => {
  beforeEach(() => {
    mocks.triage.mockReset();
    mocks.publish.mockReset();
  });

  it("throws on email.triage ok:false so the queue retries a Gmail list failure", async () => {
    mocks.triage.mockResolvedValue({
      ok: false,
      skipped: "gmail list failed",
      processed: 0,
      tasksCreated: 0,
      jobUpdates: 0,
      draftsCreated: 0,
      tagged: 0,
      labelsApplied: 0,
      aiUsed: 0,
      failures: 0,
    });
    const handler = jobHandlers()["email.triage"]!;
    await expect(handler(ctx())).rejects.toThrow(/gmail list failed/u);
  });

  it("treats a genuine triage skip as a successful skip note", async () => {
    mocks.triage.mockResolvedValue({
      ok: true,
      skipped: "not_connected",
      processed: 0,
      tasksCreated: 0,
      jobUpdates: 0,
      draftsCreated: 0,
      tagged: 0,
      labelsApplied: 0,
      aiUsed: 0,
      failures: 0,
    });
    const context = ctx();
    const handler = jobHandlers()["email.triage"]!;
    await expect(handler(context)).resolves.toEqual({ note: "skipped: not_connected" });
    expect(context.log).toHaveBeenCalledWith("info", "email triage skipped: not_connected");
  });

  it("returns processed note on a successful triage pass", async () => {
    mocks.triage.mockResolvedValue({
      ok: true,
      processed: 2,
      tasksCreated: 1,
      jobUpdates: 1,
      draftsCreated: 0,
      tagged: 2,
      labelsApplied: 1,
      aiUsed: 0,
      failures: 0,
    });
    const handler = jobHandlers()["email.triage"]!;
    await expect(handler(ctx())).resolves.toEqual({ note: "processed 2" });
  });
});
