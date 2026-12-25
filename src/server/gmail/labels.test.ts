/** @vitest-environment node */
import { rmSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

import { GmailApiError, type GmailTransport } from "./client";

const DB_FILE = `.data/gmail-labels-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { migrate } = await import("drizzle-orm/libsql/migrator");
const { eq } = await import("drizzle-orm");
const { db } = await import("@/server/db");
const { gmail_labels, users } = await import("@/server/db/schema");
const { EMAIL_TAGS } = await import("./tags");
const { GMAIL_LABEL_PREFIX, applyLabelsToMessage, gmailLabelName } = await import("./labels");

const USER = "01HLABELS000000000000000001";
const STALE_USER = "01HLABELS000000000000000002";
const NOW = new Date("2026-12-25T10:00:00.000Z");

class FakeLabelTransport implements GmailTransport {
  labels: Array<{ id: string; name: string }> = [];
  created: string[] = [];
  added: Array<{ messageId: string; labelIds: string[] }> = [];
  listCalls = 0;
  failAdd = false;
  validateIds = false;
  async listMessageIds(): Promise<string[]> {
    return [];
  }
  async getMessage(): Promise<never> {
    throw new Error("not used");
  }
  async createDraft(): Promise<never> {
    throw new Error("not used");
  }
  async listLabels() {
    this.listCalls += 1;
    return [...this.labels];
  }
  async createLabel(name: string) {
    const label = { id: `lbl-${this.created.length + 1}`, name };
    this.created.push(name);
    this.labels.push(label);
    return label;
  }
  async addMessageLabels(messageId: string, labelIds: string[]) {
    if (this.failAdd) throw new Error("modify failed");
    if (this.validateIds) {
      const known = new Set(this.labels.map((label) => label.id));
      if (labelIds.some((id) => !known.has(id))) {
        throw new GmailApiError("gmail api request failed with status 400", 400);
      }
    }
    this.added.push({ messageId, labelIds });
  }
}

describe("Gmail label mapping and cache (ADR-157)", () => {
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./drizzle" });
    const userRows = [
      { id: USER, email: "labels@example.test" },
      { id: STALE_USER, email: "labels-stale@example.test" },
    ];
    await db.insert(users).values(
      userRows.map((user) => ({
        id: user.id,
        email: user.email,
        name: "Labels",
        created_at: new Date(),
        updated_at: new Date(),
      })),
    );
  });

  it("maps every local tag to a unique prefixed Gmail label name", () => {
    const names = EMAIL_TAGS.map(gmailLabelName);
    expect(new Set(names).size).toBe(EMAIL_TAGS.length);
    for (const name of names) expect(name.startsWith(GMAIL_LABEL_PREFIX)).toBe(true);
    expect(gmailLabelName("needs-reply")).toBe("LifeOS/Needs Reply");
    expect(gmailLabelName("job-updated")).toBe("LifeOS/Job Updated");
  });

  it("reuses existing Gmail labels, caches ids, and adds labels without removing any", async () => {
    const transport = new FakeLabelTransport();
    transport.labels.push({ id: "existing-skip", name: "LifeOS/Skipped" });
    const first = await applyLabelsToMessage(
      USER,
      transport,
      ["skipped", "deadline", "task-created"],
      "gmail-msg-1",
      NOW,
    );
    expect(first.labels).toEqual(["LifeOS/Skipped", "LifeOS/Deadline", "LifeOS/Task Created"]);
    expect(first.labelIds).toHaveLength(3);
    expect(transport.created).toEqual(["LifeOS/Deadline", "LifeOS/Task Created"]);
    expect(transport.listCalls).toBe(1);
    expect(transport.added).toEqual([{ messageId: "gmail-msg-1", labelIds: first.labelIds }]);

    const cached = await db.select().from(gmail_labels).where(eq(gmail_labels.user_id, USER));
    expect(cached.map((row) => row.name).sort()).toEqual([
      "LifeOS/Deadline",
      "LifeOS/Skipped",
      "LifeOS/Task Created",
    ]);

    // Second message with cached labels: no list/create call, add-only modify with cached ids.
    const second = await applyLabelsToMessage(
      USER,
      transport,
      ["skipped", "deadline"],
      "gmail-msg-2",
      NOW,
    );
    expect(second.labelIds).toEqual([first.labelIds[0], first.labelIds[1]]);
    expect(transport.listCalls).toBe(1);
    expect(transport.created).toHaveLength(2);
    expect(transport.added).toHaveLength(2);
    expect(transport.added[1]).toEqual({
      messageId: "gmail-msg-2",
      labelIds: [first.labelIds[0], first.labelIds[1]],
    });
  });

  it("does nothing for an empty tag list and fails loudly without label capability or modify success", async () => {
    const empty = new FakeLabelTransport();
    await expect(applyLabelsToMessage(USER, empty, [], "m", NOW)).resolves.toEqual({
      labelIds: [],
      labels: [],
    });
    expect(empty.added).toEqual([]);

    const noCapability: GmailTransport = {
      async listMessageIds() {
        return [];
      },
      async getMessage() {
        throw new Error("not used");
      },
      async createDraft() {
        return { draftId: "d" };
      },
    };
    await expect(applyLabelsToMessage(USER, noCapability, ["deadline"], "m", NOW)).rejects.toThrow(
      /label transport is unavailable/u,
    );

    const failing = new FakeLabelTransport();
    failing.failAdd = true;
    await expect(applyLabelsToMessage(USER, failing, ["skipped"], "m", NOW)).rejects.toThrow(
      /modify failed/u,
    );
  });

  it("invalidates stale cached ids and retries once after a remote label deletion", async () => {
    const transport = new FakeLabelTransport();
    transport.validateIds = true;
    const first = await applyLabelsToMessage(
      STALE_USER,
      transport,
      ["deadline", "task-created"],
      "stale-m1",
      NOW,
    );
    expect(first.recovered).toBeUndefined();
    expect(first.labelIds).toHaveLength(2);

    // Simulate the user deleting those labels in Gmail: cached ids are now invalid remotely.
    transport.labels = [];
    const listCallsBefore = transport.listCalls;
    const createdBefore = transport.created.length;
    const second = await applyLabelsToMessage(
      STALE_USER,
      transport,
      ["deadline", "task-created"],
      "stale-m2",
      NOW,
    );
    expect(second.recovered).toBe(true);
    expect(second.labelIds).toHaveLength(2);
    expect(second.labelIds).not.toEqual(first.labelIds);
    expect(transport.listCalls).toBe(listCallsBefore + 1);
    expect(transport.created.slice(createdBefore)).toEqual([
      "LifeOS/Deadline",
      "LifeOS/Task Created",
    ]);
    expect(transport.added.at(-1)).toEqual({
      messageId: "stale-m2",
      labelIds: second.labelIds,
    });
    const cached = await db.select().from(gmail_labels).where(eq(gmail_labels.user_id, STALE_USER));
    expect(cached.map((row) => row.gmail_label_id).sort()).toEqual([...second.labelIds].sort());
  });
});
