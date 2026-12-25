/** @vitest-environment node */
import { rmSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

import type { GmailMessageData, GmailTransport } from "./client";

const DB_FILE = `.data/gmail-label-writeback-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { migrate } = await import("drizzle-orm/libsql/migrator");
const { and, eq } = await import("drizzle-orm");
const { db } = await import("@/server/db");
const { autopilot_actions, gmail_labels, gmail_messages, users } =
  await import("@/server/db/schema");
const { listTriagedMessages, triageGmailInbox } = await import("./triage");

const USER = "01HLBLWB000000000000000001";
const USER_NO = "01HLBLWB000000000000000002";
const USER_FAIL = "01HLBLWB000000000000000003";
const NOW = new Date("2026-12-25T10:00:00.000Z");

class LabelTransport implements GmailTransport {
  labels: Array<{ id: string; name: string }> = [];
  created: string[] = [];
  added: Array<{ messageId: string; labelIds: string[] }> = [];
  failLabels = false;
  constructor(private messages: GmailMessageData[]) {}
  async listMessageIds(): Promise<string[]> {
    return this.messages.map((message) => message.id);
  }
  async getMessage(id: string): Promise<GmailMessageData> {
    const found = this.messages.find((message) => message.id === id);
    if (!found) throw new Error(`missing fake message ${id}`);
    return found;
  }
  async createDraft(input: { to: string; subject: string; body: string }) {
    return { draftId: `draft-${input.to}` };
  }
  async listLabels() {
    return [...this.labels];
  }
  async createLabel(name: string) {
    const label = { id: `lbl-${this.created.length + 1}`, name };
    this.created.push(name);
    this.labels.push(label);
    return label;
  }
  async addMessageLabels(messageId: string, labelIds: string[]) {
    if (this.failLabels) throw new Error("gmail modify failed");
    this.added.push({ messageId, labelIds });
  }
}

const message = (id: string, overrides: Partial<GmailMessageData> = {}): GmailMessageData => ({
  id,
  threadId: `t-${id}`,
  from: "news@shop.test",
  fromName: "Shop",
  subject: "Sale ends soon",
  snippet: "Unsubscribe from our newsletter",
  bodyText: "Huge discounts. Unsubscribe here.",
  receivedAt: new Date("2026-12-25T09:00:00.000Z"),
  labels: ["UNREAD"],
  ...overrides,
});

describe("opt-in Gmail label write-back in triage (ADR-157)", () => {
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./drizzle" });
    await db.insert(users).values(
      [USER, USER_NO, USER_FAIL].map((id) => ({
        id,
        email: `${id.toLowerCase()}@example.test`,
        name: id,
        created_at: new Date(),
        updated_at: new Date(),
      })),
    );
  });

  it("applies cached/created Gmail labels only when labelWriteBack is enabled, then dedupes", async () => {
    const transport = new LabelTransport([
      message("m-deadline", {
        from: "billing@vendor.test",
        fromName: "Vendor",
        subject: "Invoice due by 2026-12-31",
        snippet: "Please submit by 2026-12-31.",
        bodyText: "Deadline: submit by 2026-12-31.",
      }),
      message("m-skip"),
    ]);
    transport.labels.push({ id: "existing-skip", name: "LifeOS/Skipped" });

    const first = await triageGmailInbox(USER, {
      transport,
      model: null,
      labelWriteBack: true,
      now: NOW,
    });
    expect(first).toMatchObject({
      ok: true,
      processed: 2,
      tagged: 2,
      labelsApplied: 2,
      failures: 0,
    });
    expect(transport.created).toEqual(["LifeOS/Deadline", "LifeOS/Task Created"]);
    expect(transport.created).not.toContain("LifeOS/Skipped");
    expect(transport.added).toHaveLength(2);
    const skipAdd = transport.added.find((row) => row.messageId === "m-skip");
    expect(skipAdd?.labelIds).toEqual(["existing-skip"]);
    const deadlineAdd = transport.added.find((row) => row.messageId === "m-deadline");
    expect(deadlineAdd?.labelIds).toHaveLength(2);

    const rows = await db.select().from(gmail_messages).where(eq(gmail_messages.user_id, USER));
    expect(JSON.parse(rows.find((row) => row.gmail_id === "m-deadline")?.tags ?? "[]")).toEqual([
      "deadline",
      "task-created",
    ]);
    expect(JSON.parse(rows.find((row) => row.gmail_id === "m-skip")?.tags ?? "[]")).toEqual([
      "skipped",
    ]);

    const labels = await db.select().from(gmail_labels).where(eq(gmail_labels.user_id, USER));
    expect(labels.map((row) => row.name).sort()).toEqual([
      "LifeOS/Deadline",
      "LifeOS/Skipped",
      "LifeOS/Task Created",
    ]);

    const actions = await db
      .select()
      .from(autopilot_actions)
      .where(and(eq(autopilot_actions.user_id, USER), eq(autopilot_actions.action, "data.tag")));
    expect(actions).toHaveLength(4); // 2 local tag actions + 2 Gmail label actions
    expect(actions.filter((row) => row.payload.includes('"destination":"gmail"'))).toHaveLength(2);
    expect(actions.every((row) => row.status === "executed")).toBe(true);

    const second = await triageGmailInbox(USER, {
      transport,
      model: null,
      labelWriteBack: true,
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(second).toMatchObject({ processed: 0, tagged: 0, labelsApplied: 0 });
    expect(transport.added).toHaveLength(2);
  });

  it("keeps labels untouched when the opt-in capability is absent", async () => {
    const transport = new LabelTransport([message("m-no-labels")]);
    const result = await triageGmailInbox(USER_NO, {
      transport,
      model: null,
      labelWriteBack: false,
      now: NOW,
    });
    expect(result).toMatchObject({ processed: 1, tagged: 1, labelsApplied: 0, failures: 0 });
    expect(transport.created).toEqual([]);
    expect(transport.added).toEqual([]);
    const rows = await listTriagedMessages(USER_NO);
    expect(JSON.parse(rows[0]?.tags ?? "[]")).toEqual(["skipped"]);
  });

  it("keeps local tags and records a failed label action when the Gmail modify call fails", async () => {
    const transport = new LabelTransport([
      message("m-fail", {
        from: "billing@vendor.test",
        subject: "Invoice due by 2026-12-31",
        snippet: "Please submit by 2026-12-31.",
        bodyText: "Deadline: submit by 2026-12-31.",
      }),
    ]);
    transport.failLabels = true;
    const result = await triageGmailInbox(USER_FAIL, {
      transport,
      model: null,
      labelWriteBack: true,
      now: NOW,
    });
    expect(result).toMatchObject({
      ok: true,
      processed: 1,
      tagged: 1,
      labelsApplied: 0,
      failures: 1,
    });
    const rows = await listTriagedMessages(USER_FAIL);
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]?.tags ?? "[]")).toEqual(["deadline", "task-created"]);
    const actions = await db
      .select()
      .from(autopilot_actions)
      .where(
        and(eq(autopilot_actions.user_id, USER_FAIL), eq(autopilot_actions.action, "data.tag")),
      );
    expect(actions.filter((row) => row.status === "failed")).toHaveLength(1);
    expect(actions.filter((row) => row.status === "executed")).toHaveLength(1);
  });
});
