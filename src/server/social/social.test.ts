/** @vitest-environment node */
import { rmSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

import type { SocialPublishInput, SocialDeleteInput, SocialTransport } from "./providers";

const DB_FILE = `.data/social-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { migrate } = await import("drizzle-orm/libsql/migrator");
const { and, eq } = await import("drizzle-orm");
const { db } = await import("@/server/db");
const { autopilot_actions, social_posts, users } = await import("@/server/db/schema");
const { rejectAction, listApprovalQueue } = await import("@/server/autopilot/actions");
const { approveAutopilotAction } = await import("@/server/autopilot/execute");
const { saveAutopilotSettings } = await import("@/server/autopilot/settings");
const { saveSocialAccount, listSocialAccounts } = await import("./accounts");
const {
  cancelSocialPost,
  createSocialPost,
  listSocialPosts,
  publishSocialPost,
  scheduleSocialPost,
  undoSocialPost,
  updateSocialPost,
} = await import("./posts");

const USER = "01HSOCIAL000000000000000001";
const NOW = new Date("2026-12-25T10:00:00.000Z");

class FakeSocialTransport implements SocialTransport {
  published: SocialPublishInput[] = [];
  deleted: SocialDeleteInput[] = [];
  failNext = false;
  async publish(input: SocialPublishInput): Promise<{ externalPostId: string }> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("provider exploded");
    }
    this.published.push(input);
    return { externalPostId: `${input.provider}-post-${this.published.length}` };
  }
  async delete(input: SocialDeleteInput): Promise<void> {
    this.deleted.push(input);
  }
}

describe("social drafting, scheduling and policy-gated publishing (ADR-150)", () => {
  let accountId = "";
  let otherAccountId = "";

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./drizzle" });
    await db.insert(users).values({
      id: USER,
      email: "social-user@example.test",
      name: "Social User",
      created_at: new Date(),
      updated_at: new Date(),
    });
    const account = await saveSocialAccount(USER, {
      provider: "x",
      externalId: "x-user-1",
      handle: "@dana",
      accessToken: "secret-access-token",
      refreshToken: "secret-refresh-token",
      expiresAt: null,
      scopes: ["tweet.read", "tweet.write"],
    });
    accountId = account.id;
    const other = await saveSocialAccount(USER, {
      provider: "linkedin",
      externalId: "li-user-1",
      handle: "Dana Li",
      accessToken: "li-secret-token",
      expiresAt: null,
      scopes: ["w_member_social"],
    });
    otherAccountId = other.id;
  });

  it("creates drafts, schedules them, enforces provider length limits and hides tokens", async () => {
    const draft = await createSocialPost(USER, {
      accountId,
      body: "Draft post body",
      templateKey: "weekly",
      now: NOW,
    });
    expect(draft.status).toBe("draft");
    const updated = await updateSocialPost(USER, draft.id, { body: "Edited draft body" });
    expect(updated?.body).toBe("Edited draft body");
    const scheduled = await scheduleSocialPost(USER, draft.id, new Date(NOW.getTime() + 3_600_000));
    expect(scheduled?.status).toBe("scheduled");

    await expect(
      createSocialPost(USER, { accountId, body: "x".repeat(281), now: NOW }),
    ).rejects.toThrow(/280 characters/);
    // LinkedIn allows a longer post.
    const li = await createSocialPost(USER, {
      accountId: otherAccountId,
      body: "l".repeat(1_000),
      now: NOW,
    });
    expect(li.provider).toBe("linkedin");

    const views = await listSocialPosts(USER, 20, NOW);
    expect(views.map((view) => view.body)).toEqual(expect.arrayContaining(["Edited draft body"]));
    expect(JSON.stringify(views)).not.toContain("secret-access-token");
    expect(JSON.stringify(views)).not.toContain("li-secret-token");
    const accounts = await listSocialAccounts(USER);
    expect(JSON.stringify(accounts)).not.toContain("secret-access-token");

    const cancelled = await cancelSocialPost(USER, draft.id, NOW);
    expect(cancelled?.status).toBe("cancelled");
  });

  it("queues unlisted templates and unlisted accounts instead of publishing", async () => {
    await saveAutopilotSettings(USER, {
      allowedTemplates: ["weekly"],
      allowedAccounts: [accountId],
      dailyPublishCap: 5,
      undoWindowMinutes: 15,
    });
    const transport = new FakeSocialTransport();
    const unlistedTemplate = await createSocialPost(USER, {
      accountId,
      body: "Unlisted template post",
      templateKey: "promo",
      scheduledFor: new Date(NOW.getTime() - 1_000),
      now: NOW,
    });
    const queued = await publishSocialPost(USER, unlistedTemplate.id, { now: NOW, transport });
    expect(queued).toMatchObject({ ok: false, status: "queued" });
    expect(transport.published).toHaveLength(0);
    expect(queued.actionId).toBeTruthy();

    const unlistedAccount = await createSocialPost(USER, {
      accountId: otherAccountId,
      body: "Unlisted account post",
      templateKey: "weekly",
      scheduledFor: new Date(NOW.getTime() - 1_000),
      now: NOW,
    });
    const queuedAccount = await publishSocialPost(USER, unlistedAccount.id, {
      now: NOW,
      transport,
    });
    expect(queuedAccount).toMatchObject({ ok: false, status: "queued" });
    expect(transport.published).toHaveLength(0);

    const queue = await listApprovalQueue(USER);
    expect(queue).toHaveLength(2);
    expect(queue.every((row) => row.action === "social.publish")).toBe(true);

    // Rejecting one removes it from the queue without any side effect.
    const rejected = await rejectAction(USER, queued.actionId ?? "", "not now", NOW);
    expect(rejected?.status).toBe("rejected");
    expect(await listApprovalQueue(USER)).toHaveLength(1);
  });

  it("auto-publishes allowlisted posts within the cap, queues beyond it, executes approved actions, and enforces undo", async () => {
    // Clear earlier queued action for this user so the cap test is clean.
    await db
      .delete(autopilot_actions)
      .where(
        and(eq(autopilot_actions.user_id, USER), eq(autopilot_actions.action, "social.publish")),
      );
    const transport = new FakeSocialTransport();
    await saveAutopilotSettings(USER, {
      allowedTemplates: ["weekly"],
      allowedAccounts: [accountId],
      dailyPublishCap: 1,
      undoWindowMinutes: 15,
    });

    const postA = await createSocialPost(USER, {
      accountId,
      body: "First allowed post",
      templateKey: "weekly",
      scheduledFor: new Date(NOW.getTime() - 1_000),
      now: NOW,
    });
    const first = await publishSocialPost(USER, postA.id, { now: NOW, transport });
    expect(first).toMatchObject({ ok: true, status: "published", externalPostId: "x-post-1" });
    expect(transport.published).toHaveLength(1);
    expect(transport.published[0]).toMatchObject({ provider: "x", externalId: "x-user-1" });
    let rows = await listSocialPosts(USER, 20, NOW);
    const publishedA = rows.find((row) => row.id === postA.id);
    expect(publishedA?.status).toBe("published");
    expect(publishedA?.undoAvailable).toBe(true);
    const actionsA = await db
      .select()
      .from(autopilot_actions)
      .where(
        and(eq(autopilot_actions.user_id, USER), eq(autopilot_actions.action, "social.publish")),
      );
    expect(actionsA.find((row) => row.status === "executed")?.classification).toBe("limited");

    // Daily publish cap (1) reached: the next allowlisted post queues instead.
    const postB = await createSocialPost(USER, {
      accountId,
      body: "Second post over cap",
      templateKey: "weekly",
      scheduledFor: new Date(NOW.getTime() - 1_000),
      now: new Date(NOW.getTime() + 60_000),
    });
    const second = await publishSocialPost(USER, postB.id, {
      now: new Date(NOW.getTime() + 60_000),
      transport,
    });
    expect(second).toMatchObject({ ok: false, status: "queued" });
    expect(transport.published).toHaveLength(1);
    const queue = await listApprovalQueue(USER);
    expect(queue).toHaveLength(1);

    // Human approval publishes through the same official transport.
    const approved = await approveAutopilotAction(USER, queue[0]?.id ?? "", {
      now: new Date(NOW.getTime() + 120_000),
      transport,
    });
    expect(approved.ok).toBe(true);
    expect(transport.published).toHaveLength(2);
    expect(await listApprovalQueue(USER)).toHaveLength(0);
    rows = await listSocialPosts(USER, 20, new Date(NOW.getTime() + 120_000));
    expect(rows.find((row) => row.id === postB.id)?.status).toBe("published");

    // Undo inside the window calls the official delete endpoint and marks the post deleted.
    const undone = await undoSocialPost(USER, postA.id, {
      now: new Date(NOW.getTime() + 300_000),
      transport,
    });
    expect(undone.ok).toBe(true);
    expect(transport.deleted).toHaveLength(1);
    expect(transport.deleted[0]).toMatchObject({ provider: "x", externalPostId: "x-post-1" });
    rows = await listSocialPosts(USER, 20, new Date(NOW.getTime() + 300_000));
    expect(rows.find((row) => row.id === postA.id)?.status).toBe("deleted");
    expect((await undoSocialPost(USER, postA.id, { transport })).ok).toBe(false);

    // Undo after the deadline is refused.
    const late = await undoSocialPost(USER, postB.id, {
      now: new Date(NOW.getTime() + 30 * 60_000),
      transport,
    });
    expect(late).toMatchObject({ ok: false, error: "undo window expired" });
    expect(transport.deleted).toHaveLength(1);
  });

  it("reverts a post to scheduled when the provider fails so the queue can retry", async () => {
    await db
      .delete(autopilot_actions)
      .where(
        and(eq(autopilot_actions.user_id, USER), eq(autopilot_actions.action, "social.publish")),
      );
    const transport = new FakeSocialTransport();
    transport.failNext = true;
    const post = await createSocialPost(USER, {
      accountId,
      body: "Will fail once",
      templateKey: "weekly",
      scheduledFor: new Date(NOW.getTime() - 1_000),
      now: NOW,
    });
    const failed = await publishSocialPost(USER, post.id, { now: NOW, transport });
    expect(failed).toMatchObject({ ok: false, status: "failed", error: "provider exploded" });
    const [row] = await db.select().from(social_posts).where(eq(social_posts.id, post.id));
    expect(row?.status).toBe("scheduled");
    expect(row?.error).toContain("provider exploded");

    const retried = await publishSocialPost(USER, post.id, { now: NOW, transport });
    expect(retried).toMatchObject({ ok: true, status: "published" });
    expect(transport.published).toHaveLength(1);
  });
});
