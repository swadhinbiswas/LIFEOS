/** @vitest-environment node */
import { rmSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

import type { GmailTransport } from "./client";

const DB_FILE = `.data/gmail-relabel-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { migrate } = await import("drizzle-orm/libsql/migrator");
const { and, eq } = await import("drizzle-orm");
const { db } = await import("@/server/db");
const { autopilot_actions, gmail_labels, gmail_messages, users } =
  await import("@/server/db/schema");
const { syncTriagedGmailLabels } = await import("./relabel");

const USER = "01HRELABEL00000000000000001";
const OTHER = "01HRELABEL00000000000000002";
const FAIL_USER = "01HRELABEL00000000000000003";
const WINDOW_USER = "01HRELABEL00000000000000004";
const NOW = new Date("2026-12-25T10:00:00.000Z");

class LabelTransport implements GmailTransport {
  labels: Array<{ id: string; name: string }> = [];
  created: string[] = [];
  added: Array<{ messageId: string; labelIds: string[] }> = [];
  failAdd = false;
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
    this.added.push({ messageId, labelIds });
  }
}

async function insertMessage(input: {
  id: string;
  userId?: string;
  gmailId: string;
  receivedAt: Date;
  processed?: boolean;
  tags?: string;
  category?: string | null;
  cardId?: string | null;
  applicationId?: string | null;
  draftId?: string | null;
  triageJson?: string | null;
}) {
  await db.insert(gmail_messages).values({
    id: input.id,
    user_id: input.userId ?? USER,
    gmail_id: input.gmailId,
    thread_id: `t-${input.gmailId}`,
    from_address: "sender@example.test",
    from_name: "Sender",
    subject: `Subject ${input.gmailId}`,
    snippet: "snippet",
    body_text: "body",
    received_at: input.receivedAt,
    labels: '["UNREAD"]',
    tags: input.tags ?? "[]",
    triage_category: input.category ?? null,
    triage_json: input.triageJson ?? null,
    processed_at: input.processed === false ? null : input.receivedAt,
    card_id: input.cardId ?? null,
    application_id: input.applicationId ?? null,
    draft_id: input.draftId ?? null,
  });
}

describe("manual Gmail label sync for already-triaged mail (ADR-158)", () => {
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./drizzle" });
    await db.insert(users).values(
      [USER, OTHER, FAIL_USER, WINDOW_USER].map((id) => ({
        id,
        email: `${id.toLowerCase()}@example.test`,
        name: id,
        created_at: new Date(),
        updated_at: new Date(),
      })),
    );
    // Newest first: old-deadline, ai-old, old-stored. Plus ineligible untriaged / untagged rows.
    await insertMessage({
      id: "msg-old-deadline",
      gmailId: "g-old-deadline",
      receivedAt: new Date("2026-12-25T09:30:00.000Z"),
      category: "deadline",
      cardId: "card-1",
    });
    await insertMessage({
      id: "msg-old-ai",
      gmailId: "g-old-ai",
      receivedAt: new Date("2026-12-25T09:20:00.000Z"),
      category: "job",
      draftId: "draft-1",
      triageJson: JSON.stringify({ source: "ai" }),
    });
    await insertMessage({
      id: "msg-old-stored",
      gmailId: "g-old-stored",
      receivedAt: new Date("2026-12-25T09:10:00.000Z"),
      tags: JSON.stringify(["job", "draft-created"]),
    });
    await insertMessage({
      id: "msg-untriaged",
      gmailId: "g-untriaged",
      receivedAt: new Date("2026-12-25T09:05:00.000Z"),
      processed: false,
      category: "deadline",
    });
    await insertMessage({
      id: "msg-no-tags",
      gmailId: "g-no-tags",
      receivedAt: new Date("2026-12-25T09:00:00.000Z"),
    });
    await insertMessage({
      id: "msg-fail",
      userId: FAIL_USER,
      gmailId: "g-fail",
      receivedAt: new Date("2026-12-25T09:00:00.000Z"),
      category: "deadline",
      cardId: "card-fail",
    });
  });

  it("skips cleanly without a connection or without label-write-back capability", async () => {
    const noConnection = await syncTriagedGmailLabels(OTHER, { now: NOW });
    expect(noConnection).toMatchObject({ ok: true, skipped: "not_connected", eligible: 0 });

    const transport = new LabelTransport();
    const noCapability = await syncTriagedGmailLabels(USER, {
      transport,
      labelWriteBack: false,
      now: NOW,
    });
    expect(noCapability).toMatchObject({ ok: true, skipped: "labels_off", labeled: 0 });
    expect(transport.added).toEqual([]);
    expect(transport.created).toEqual([]);
  });

  it("batches newest eligible rows, derives/persists old tags, and is idempotent on repeat calls", async () => {
    const transport = new LabelTransport();
    const first = await syncTriagedGmailLabels(USER, {
      transport,
      labelWriteBack: true,
      now: NOW,
      limit: 2,
    });
    expect(first).toEqual({
      ok: true,
      eligible: 3,
      labeled: 2,
      failures: 0,
      remaining: 1,
    });
    // Newest two eligible: derived deadline + action link, and ai-tagged job + draft + ai-triaged.
    expect(transport.added.map((row) => row.messageId)).toEqual(["g-old-deadline", "g-old-ai"]);
    expect(transport.created).toEqual(
      expect.arrayContaining([
        "LifeOS/Deadline",
        "LifeOS/Task Created",
        "LifeOS/Job",
        "LifeOS/Draft Created",
        "LifeOS/AI Triaged",
      ]),
    );

    const rows = await db.select().from(gmail_messages).where(eq(gmail_messages.user_id, USER));
    expect(JSON.parse(rows.find((row) => row.gmail_id === "g-old-deadline")?.tags ?? "[]")).toEqual(
      ["deadline", "task-created"],
    );
    expect(JSON.parse(rows.find((row) => row.gmail_id === "g-old-ai")?.tags ?? "[]")).toEqual([
      "job",
      "draft-created",
      "ai-triaged",
    ]);

    const actions = await db
      .select()
      .from(autopilot_actions)
      .where(and(eq(autopilot_actions.user_id, USER), eq(autopilot_actions.action, "data.tag")));
    expect(actions).toHaveLength(2);
    expect(actions.every((row) => row.status === "executed")).toBe(true);
    expect(actions.every((row) => row.payload.includes('"manual":true'))).toBe(true);

    const second = await syncTriagedGmailLabels(USER, {
      transport,
      labelWriteBack: true,
      now: NOW,
      limit: 2,
    });
    expect(second).toEqual({
      ok: true,
      eligible: 1,
      labeled: 1,
      failures: 0,
      remaining: 0,
    });
    expect(transport.added.at(-1)?.messageId).toBe("g-old-stored");

    const third = await syncTriagedGmailLabels(USER, {
      transport,
      labelWriteBack: true,
      now: NOW,
      limit: 2,
    });
    expect(third).toEqual({ ok: true, eligible: 0, labeled: 0, failures: 0, remaining: 0 });
    expect(transport.added).toHaveLength(3);
    const cached = await db.select().from(gmail_labels).where(eq(gmail_labels.user_id, USER));
    expect(cached.map((row) => row.name).sort()).toEqual([
      "LifeOS/AI Triaged",
      "LifeOS/Deadline",
      "LifeOS/Draft Created",
      "LifeOS/Job",
      "LifeOS/Task Created",
    ]);
  });

  it("marks a failed label action, keeps local tags, and does not silently retry it", async () => {
    const transport = new LabelTransport();
    transport.failAdd = true;
    const result = await syncTriagedGmailLabels(FAIL_USER, {
      transport,
      labelWriteBack: true,
      now: NOW,
    });
    expect(result).toEqual({
      ok: true,
      eligible: 1,
      labeled: 0,
      failures: 1,
      remaining: 0,
    });
    const rows = await db
      .select()
      .from(gmail_messages)
      .where(eq(gmail_messages.user_id, FAIL_USER));
    expect(JSON.parse(rows[0]?.tags ?? "[]")).toEqual(["deadline", "task-created"]);
    const actions = await db
      .select()
      .from(autopilot_actions)
      .where(
        and(eq(autopilot_actions.user_id, FAIL_USER), eq(autopilot_actions.action, "data.tag")),
      );
    expect(actions).toHaveLength(1);
    expect(actions[0]?.status).toBe("failed");

    transport.failAdd = false;
    const retry = await syncTriagedGmailLabels(FAIL_USER, {
      transport,
      labelWriteBack: true,
      now: NOW,
    });
    expect(retry).toEqual({ ok: true, eligible: 0, labeled: 0, failures: 0, remaining: 0 });
    expect(transport.added).toEqual([]);
  });

  it("does not let 200 already-acted newer messages hide an older eligible message", async () => {
    // 200 newest rows already have gmail:labels actions; the oldest (index 200) has none.
    const messageRows = Array.from({ length: 201 }, (_, index) => ({
      id: `win-msg-${index}`,
      user_id: WINDOW_USER,
      gmail_id: `g-win-${index}`,
      received_at: new Date(NOW.getTime() - index * 1_000),
      tags: JSON.stringify(["skipped"]),
      processed_at: NOW,
    }));
    const actionRows = Array.from({ length: 200 }, (_, index) => ({
      id: `win-act-${index}`,
      user_id: WINDOW_USER,
      action: "data.tag",
      source: "gmail",
      classification: "auto",
      status: "executed",
      summary: "pre-existing label action",
      payload: JSON.stringify({ destination: "gmail" }),
      dedupe_key: `gmail:labels:g-win-${index}`,
    }));
    for (let offset = 0; offset < messageRows.length; offset += 50) {
      await db.insert(gmail_messages).values(messageRows.slice(offset, offset + 50));
    }
    for (let offset = 0; offset < actionRows.length; offset += 50) {
      await db.insert(autopilot_actions).values(actionRows.slice(offset, offset + 50));
    }

    const transport = new LabelTransport();
    const result = await syncTriagedGmailLabels(WINDOW_USER, {
      transport,
      labelWriteBack: true,
      now: NOW,
    });
    expect(result).toEqual({
      ok: true,
      eligible: 1,
      labeled: 1,
      failures: 0,
      remaining: 0,
    });
    expect(transport.added).toEqual([{ messageId: "g-win-200", labelIds: [expect.any(String)] }]);
  });
});
