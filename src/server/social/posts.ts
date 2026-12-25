import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { newId } from "@/lib/id";
import { getTimeZone } from "@/server/settings";
import {
  evaluateAndRecordAction,
  markActionExecuted,
  markActionFailed,
  markActionUndone,
  policySettingsFrom,
  recordExecutedAction,
  usageForPolicy,
  type ActionRow,
} from "@/server/autopilot/actions";
import { evaluatePolicy } from "@/server/autopilot/policy";
import { getAutopilotSettings } from "@/server/autopilot/settings";
import { db } from "@/server/db";
import { autopilot_actions, social_accounts, social_posts } from "@/server/db/schema";

import { getSocialAccountRow, getSocialAccountToken } from "./accounts";
import {
  SOCIAL_LIMITS,
  createSocialTransport,
  type SocialProvider,
  type SocialTransport,
} from "./providers";

/**
 * Social drafts, schedules and policy-gated publishing (ADR-150).
 *
 * - Draft/schedule are local writes; the scheduler tick picks due `scheduled` rows.
 * - Publishing evaluates the policy engine first: allowlisted template + account + daily cap run
 *   automatically (LIMITED); anything else becomes an approval-queue action and does not publish.
 * - A successful publish records a delete-based undo window; `undoSocialPost` calls the provider's
 *   official delete endpoint within that window.
 */

export type SocialPostRow = typeof social_posts.$inferSelect;

export interface SocialPostView extends SocialPostRow {
  provider: SocialProvider;
  handle: string;
  undoAvailable: boolean;
}

const bodySchema = z.string().trim().min(1).max(5_000);

export function postLimitFor(provider: SocialProvider): number {
  return SOCIAL_LIMITS[provider];
}

function validateBody(provider: SocialProvider, body: string): string {
  const parsed = bodySchema.parse(body);
  const limit = postLimitFor(provider);
  if (parsed.length > limit) {
    throw new Error(`${provider} posts are limited to ${limit} characters`);
  }
  return parsed;
}

function toView(
  row: SocialPostRow,
  account: { provider: string; handle: string },
  now: Date,
): SocialPostView {
  return {
    ...row,
    provider: account.provider === "linkedin" ? "linkedin" : "x",
    handle: account.handle,
    undoAvailable:
      row.status === "published" &&
      row.undo_deadline !== null &&
      new Date(row.undo_deadline).getTime() >= now.getTime(),
  };
}

export async function listSocialPosts(
  userId: string,
  limit = 50,
  now: Date = new Date(),
): Promise<SocialPostView[]> {
  const rows = await db
    .select({ post: social_posts, account: social_accounts })
    .from(social_posts)
    .innerJoin(social_accounts, eq(social_accounts.id, social_posts.account_id))
    .where(eq(social_posts.user_id, userId))
    .orderBy(desc(social_posts.created_at))
    .limit(Math.min(limit, 100));
  return rows.map((row) => toView(row.post, row.account, now));
}

export async function getSocialPost(
  userId: string,
  postId: string,
): Promise<SocialPostView | null> {
  const [row] = await db
    .select({ post: social_posts, account: social_accounts })
    .from(social_posts)
    .innerJoin(social_accounts, eq(social_accounts.id, social_posts.account_id))
    .where(and(eq(social_posts.id, postId), eq(social_posts.user_id, userId)))
    .limit(1);
  return row ? toView(row.post, row.account, new Date()) : null;
}

async function requireAccount(userId: string, accountId: string) {
  const account = await getSocialAccountRow(userId, accountId);
  if (!account) throw new Error("social account not found");
  if (!account.active) throw new Error("social account needs reconnect");
  return account;
}

export async function createSocialPost(
  userId: string,
  input: {
    accountId: string;
    body: string;
    templateKey?: string | null;
    scheduledFor?: Date | null;
    now?: Date;
  },
): Promise<SocialPostView> {
  const now = input.now ?? new Date();
  const account = await requireAccount(userId, input.accountId);
  const provider: SocialProvider = account.provider === "linkedin" ? "linkedin" : "x";
  const body = validateBody(provider, input.body);
  const templateKey = input.templateKey?.trim() || null;
  const scheduledFor = input.scheduledFor ?? null;
  const [row] = await db
    .insert(social_posts)
    .values({
      id: newId(),
      user_id: userId,
      account_id: account.id,
      body,
      template_key: templateKey,
      status: scheduledFor ? "scheduled" : "draft",
      scheduled_for: scheduledFor,
      created_at: now,
      updated_at: now,
    })
    .returning();
  if (!row) throw new Error("social post insert returned no row");
  return toView(row, account, now);
}

export async function updateSocialPost(
  userId: string,
  postId: string,
  input: {
    body?: string;
    templateKey?: string | null;
    scheduledFor?: Date | null;
  },
): Promise<SocialPostView | null> {
  const [existing] = await db
    .select()
    .from(social_posts)
    .where(and(eq(social_posts.id, postId), eq(social_posts.user_id, userId)))
    .limit(1);
  if (!existing) return null;
  if (!["draft", "scheduled", "failed", "cancelled"].includes(existing.status)) return null;
  const account = await requireAccount(userId, existing.account_id);
  const provider: SocialProvider = account.provider === "linkedin" ? "linkedin" : "x";
  const patch: Partial<typeof social_posts.$inferInsert> = {
    status: existing.status,
    updated_at: new Date(),
  };
  if (input.body !== undefined) patch.body = validateBody(provider, input.body);
  if (input.templateKey !== undefined) patch.template_key = input.templateKey?.trim() || null;
  if (input.scheduledFor !== undefined) {
    patch.scheduled_for = input.scheduledFor;
    patch.status = input.scheduledFor ? "scheduled" : "draft";
    patch.error = null;
  }
  const [updated] = await db
    .update(social_posts)
    .set(patch)
    .where(and(eq(social_posts.id, postId), eq(social_posts.user_id, userId)))
    .returning();
  return updated ? toView(updated, account, new Date()) : null;
}

export async function scheduleSocialPost(
  userId: string,
  postId: string,
  scheduledFor: Date,
): Promise<SocialPostView | null> {
  return updateSocialPost(userId, postId, { scheduledFor });
}

export async function cancelSocialPost(
  userId: string,
  postId: string,
  now: Date = new Date(),
): Promise<SocialPostView | null> {
  const [updated] = await db
    .update(social_posts)
    .set({ status: "cancelled", updated_at: now })
    .where(
      and(
        eq(social_posts.id, postId),
        eq(social_posts.user_id, userId),
        inArray(social_posts.status, ["draft", "scheduled", "failed"]),
      ),
    )
    .returning();
  if (!updated) return null;
  const account = await requireAccount(userId, updated.account_id);
  return toView(updated, account, now);
}

export interface PublishResult {
  ok: boolean;
  status:
    | "published"
    | "queued"
    | "failed"
    | "auth"
    | "not_found"
    | "not_claimable"
    | "already_published";
  postId?: string;
  actionId?: string;
  externalPostId?: string;
  undoDeadline?: string | null;
  error?: string;
}

async function claimPost(userId: string, postId: string, now: Date): Promise<SocialPostRow | null> {
  const [claimed] = await db
    .update(social_posts)
    .set({ status: "publishing", updated_at: now })
    .where(
      and(
        eq(social_posts.id, postId),
        eq(social_posts.user_id, userId),
        inArray(social_posts.status, ["draft", "scheduled"]),
      ),
    )
    .returning();
  return claimed ?? null;
}

async function revertPost(
  userId: string,
  postId: string,
  previousStatus: string,
  error: string,
  now: Date,
): Promise<void> {
  await db
    .update(social_posts)
    .set({ status: previousStatus, error: error.slice(0, 1_000), updated_at: now })
    .where(and(eq(social_posts.id, postId), eq(social_posts.user_id, userId)));
}

/**
 * Publish a scheduled/draft post. Safe to call from the queue handler: queued-for-approval returns
 * `queued`; provider failures revert the post to its previous status and return `failed` so the
 * caller can retry.
 */
export async function publishSocialPost(
  userId: string,
  postId: string,
  options: { now?: Date; transport?: SocialTransport } = {},
): Promise<PublishResult> {
  const now = options.now ?? new Date();
  const [post] = await db
    .select()
    .from(social_posts)
    .where(and(eq(social_posts.id, postId), eq(social_posts.user_id, userId)))
    .limit(1);
  if (!post) return { ok: false, status: "not_found" };
  if (post.status === "published") return { ok: false, status: "already_published" };
  if (!["draft", "scheduled"].includes(post.status)) {
    return { ok: false, status: "not_claimable", error: `post is ${post.status}` };
  }

  const account = await getSocialAccountRow(userId, post.account_id);
  if (!account || !account.active) return { ok: false, status: "auth", error: "account inactive" };
  const provider: SocialProvider = account.provider === "linkedin" ? "linkedin" : "x";

  const [settings, timeZone, usage] = await Promise.all([
    getAutopilotSettings(userId),
    getTimeZone(userId),
    usageForPolicy(userId, now, await getTimeZone(userId)),
  ]);
  if (!settings.socialPublishEnabled) {
    return { ok: false, status: "auth", error: "social publishing is disabled" };
  }

  const decision = evaluatePolicy({
    action: "social.publish",
    templateKey: post.template_key,
    accountId: post.account_id,
    settings: policySettingsFrom(settings),
    usage,
    providerSupportsUndo: true,
  });

  if (decision.decision !== "allow") {
    const evaluated = await evaluateAndRecordAction(userId, {
      action: "social.publish",
      source: "social",
      summary: `Post to ${provider} (${account.handle}): ${post.body.slice(0, 80)}`,
      payload: { postId: post.id, accountId: account.id, provider },
      templateKey: post.template_key,
      accountId: post.account_id,
      providerSupportsUndo: true,
      dedupeKey: `social:publish:${post.id}`,
      now,
      timeZone,
    });
    return {
      ok: false,
      status: "queued",
      postId: post.id,
      actionId: evaluated.row.id,
      error: decision.reason,
    };
  }

  const token = await getSocialAccountToken(userId, account.id, now);
  if (!token.ok) return { ok: false, status: "auth", error: token.reason };

  const claimed = await claimPost(userId, post.id, now);
  if (!claimed) return { ok: false, status: "not_claimable" };
  const transport = options.transport ?? createSocialTransport();

  try {
    const result = await transport.publish({
      provider,
      accessToken: token.accessToken,
      externalId: account.external_id,
      text: post.body,
    });
    const undoDeadline =
      settings.undoWindowMinutes > 0
        ? new Date(now.getTime() + settings.undoWindowMinutes * 60_000)
        : null;
    await db
      .update(social_posts)
      .set({
        status: "published",
        published_at: now,
        external_post_id: result.externalPostId,
        undo_deadline: undoDeadline,
        error: null,
        updated_at: now,
      })
      .where(and(eq(social_posts.id, post.id), eq(social_posts.user_id, userId)));

    const action = await recordExecutedAction(userId, {
      action: "social.publish",
      source: "social",
      summary: `Published to ${provider} (${account.handle}): ${post.body.slice(0, 80)}`,
      payload: { postId: post.id, accountId: account.id, provider },
      result: { externalPostId: result.externalPostId, undoDeadline: undoDeadline?.toISOString() },
      dedupeKey: `social:publish:${post.id}`,
      templateKey: post.template_key,
      accountId: post.account_id,
      classification: "limited",
      reason: decision.reason,
      undoDeadline,
      now,
    });

    return {
      ok: true,
      status: "published",
      postId: post.id,
      actionId: action?.id,
      externalPostId: result.externalPostId,
      undoDeadline: undoDeadline?.toISOString() ?? null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await revertPost(
      userId,
      post.id,
      claimed.status === "publishing"
        ? post.scheduled_for
          ? "scheduled"
          : "draft"
        : claimed.status,
      message,
      now,
    );
    return { ok: false, status: "failed", postId: post.id, error: message };
  }
}

/**
 * Execute an approval-queue `social.publish` action after the user approved it. The human decision
 * overrides allowlists/caps; publishing still uses the official provider transport and token.
 */
export async function executeApprovedSocialPublish(
  userId: string,
  action: ActionRow,
  options: { now?: Date; transport?: SocialTransport } = {},
): Promise<{ ok: boolean; error?: string }> {
  const now = options.now ?? new Date();
  let postId: string | null = null;
  try {
    const payload = JSON.parse(action.payload) as { postId?: string };
    postId = payload.postId ?? null;
  } catch {
    postId = null;
  }
  if (!postId) {
    await markActionFailed(userId, action.id, "action payload has no postId", now);
    return { ok: false, error: "action payload has no postId" };
  }

  const [post] = await db
    .select()
    .from(social_posts)
    .where(and(eq(social_posts.id, postId), eq(social_posts.user_id, userId)))
    .limit(1);
  if (!post) {
    await markActionFailed(userId, action.id, "post not found", now);
    return { ok: false, error: "post not found" };
  }
  if (post.status === "published") {
    await markActionExecuted(userId, action.id, {
      result: { alreadyPublished: true, externalPostId: post.external_post_id },
      undoDeadline: post.undo_deadline ? new Date(post.undo_deadline) : null,
      now,
    });
    return { ok: true };
  }

  const account = await getSocialAccountRow(userId, post.account_id);
  if (!account || !account.active) {
    await markActionFailed(userId, action.id, "social account inactive", now);
    return { ok: false, error: "social account inactive" };
  }
  const provider: SocialProvider = account.provider === "linkedin" ? "linkedin" : "x";
  const token = await getSocialAccountToken(userId, account.id, now);
  if (!token.ok) {
    await markActionFailed(userId, action.id, token.reason, now);
    return { ok: false, error: token.reason };
  }
  const claimed = await claimPost(userId, post.id, now);
  if (!claimed) {
    const error = `post is ${post.status}`;
    await markActionFailed(userId, action.id, error, now);
    return { ok: false, error };
  }

  const transport = options.transport ?? createSocialTransport();
  try {
    const result = await transport.publish({
      provider,
      accessToken: token.accessToken,
      externalId: account.external_id,
      text: post.body,
    });
    const settings = await getAutopilotSettings(userId);
    const undoDeadline =
      settings.undoWindowMinutes > 0
        ? new Date(now.getTime() + settings.undoWindowMinutes * 60_000)
        : null;
    await db
      .update(social_posts)
      .set({
        status: "published",
        published_at: now,
        external_post_id: result.externalPostId,
        undo_deadline: undoDeadline,
        error: null,
        updated_at: now,
      })
      .where(and(eq(social_posts.id, post.id), eq(social_posts.user_id, userId)));
    await markActionExecuted(userId, action.id, {
      result: { externalPostId: result.externalPostId, approvedByUser: true },
      undoDeadline,
      now,
    });
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await revertPost(userId, post.id, post.scheduled_for ? "scheduled" : "draft", message, now);
    await markActionFailed(userId, action.id, message, now);
    return { ok: false, error: message };
  }
}

export interface UndoResult {
  ok: boolean;
  error?: string;
}

/** Delete a just-published post through the provider API inside the recorded undo window. */
export async function undoSocialPost(
  userId: string,
  postId: string,
  options: { now?: Date; transport?: SocialTransport } = {},
): Promise<UndoResult> {
  const now = options.now ?? new Date();
  const [post] = await db
    .select()
    .from(social_posts)
    .where(and(eq(social_posts.id, postId), eq(social_posts.user_id, userId)))
    .limit(1);
  if (!post) return { ok: false, error: "post not found" };
  if (post.status !== "published") return { ok: false, error: "post is not published" };
  if (!post.undo_deadline || new Date(post.undo_deadline).getTime() < now.getTime()) {
    return { ok: false, error: "undo window expired" };
  }
  if (!post.external_post_id) return { ok: false, error: "post has no external id" };

  const token = await getSocialAccountToken(userId, post.account_id, now);
  if (!token.ok) return { ok: false, error: token.reason };
  const transport = options.transport ?? createSocialTransport();
  try {
    await transport.delete({
      provider: token.provider,
      accessToken: token.accessToken,
      externalPostId: post.external_post_id,
    });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  await db
    .update(social_posts)
    .set({ status: "deleted", undo_deadline: null, updated_at: now })
    .where(and(eq(social_posts.id, post.id), eq(social_posts.user_id, userId)));

  const candidates = await db
    .select()
    .from(autopilot_actions)
    .where(
      and(
        eq(autopilot_actions.user_id, userId),
        eq(autopilot_actions.action, "social.publish"),
        eq(autopilot_actions.status, "executed"),
      ),
    )
    .orderBy(desc(autopilot_actions.executed_at))
    .limit(20);
  for (const candidate of candidates) {
    try {
      const payload = JSON.parse(candidate.payload) as { postId?: string };
      if (payload.postId === postId) {
        await markActionUndone(userId, candidate.id, now);
        break;
      }
    } catch {
      // ignore malformed historical payloads
    }
  }
  return { ok: true };
}

/** Count scheduled posts for the dashboard (bounded aggregate). */
export async function scheduledPostCount(userId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)` })
    .from(social_posts)
    .where(and(eq(social_posts.user_id, userId), eq(social_posts.status, "scheduled")));
  return Number(row?.count ?? 0);
}
