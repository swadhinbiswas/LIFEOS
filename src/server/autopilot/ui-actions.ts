"use server";

import { ZodError, z } from "zod";

import { writeAudit } from "@/server/ai/audit";
import type { ActionResult } from "@/server/boards/actions";
import { getServerSession } from "@/server/auth/session";
import { disconnectGmail } from "@/server/gmail/connections";
import { syncTriagedGmailLabels } from "@/server/gmail/relabel";
import { triageGmailInbox } from "@/server/gmail/triage";
import { disconnectSocialAccount } from "@/server/social/accounts";
import {
  cancelSocialPost,
  createSocialPost,
  scheduleSocialPost,
  undoSocialPost,
} from "@/server/social/posts";
import { createTelegramLinkCode, unlinkTelegram } from "@/server/telegram";

import { rejectAction } from "./actions";
import { approveAutopilotAction } from "./execute";
import { autopilotSettingsPatch, saveAutopilotSettings, setKillSwitch } from "./settings";

/**
 * Server Actions for `/autopilot` (ADR-151): thin session-checked adapters over the autopilot
 * services. No tokens or secrets cross this boundary; results are plain JSON for the client.
 */

async function run<T>(fn: (userId: string) => Promise<T>): Promise<ActionResult<T>> {
  const session = await getServerSession();
  if (!session) return { ok: false, code: "unauthorized", message: "you are signed out" };
  try {
    return { ok: true, data: await fn(session.user.id) };
  } catch (error) {
    if (error instanceof ZodError) {
      return { ok: false, code: "invalid", message: "that input is not valid" };
    }
    return {
      ok: false,
      code: "invalid",
      message: error instanceof Error ? error.message : "something went wrong",
    };
  }
}

const idInput = z.object({ id: z.string().trim().min(1).max(80) });

export async function setKillSwitchAction(
  input: unknown,
): Promise<ActionResult<{ paused: boolean }>> {
  const parsed = z.object({ paused: z.boolean() }).safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid", message: "invalid kill switch state" };
  return run(async (userId) => {
    const settings = await setKillSwitch(userId, parsed.data.paused);
    await writeAudit(userId, {
      actor: "user",
      action: "autopilot.kill_switch",
      detail: { paused: settings.killSwitch },
    });
    return { paused: settings.killSwitch };
  });
}

export async function saveAutopilotSettingsAction(
  input: unknown,
): Promise<ActionResult<{ saved: true }>> {
  const parsed = autopilotSettingsPatch.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid", message: "invalid autopilot settings" };
  return run(async (userId) => {
    await saveAutopilotSettings(userId, parsed.data);
    await writeAudit(userId, {
      actor: "user",
      action: "autopilot.settings_updated",
      detail: { keys: Object.keys(parsed.data) },
    });
    return { saved: true as const };
  });
}

export async function approveAutopilotActionAction(
  input: unknown,
): Promise<ActionResult<{ id: string }>> {
  const parsed = idInput.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid", message: "invalid action id" };
  return run(async (userId) => {
    const result = await approveAutopilotAction(userId, parsed.data.id);
    if (!result.ok) throw new Error(result.error ?? "could not execute action");
    return { id: parsed.data.id };
  });
}

export async function rejectAutopilotActionAction(
  input: unknown,
): Promise<ActionResult<{ id: string }>> {
  const parsed = idInput.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid", message: "invalid action id" };
  return run(async (userId) => {
    const row = await rejectAction(userId, parsed.data.id);
    if (!row) throw new Error("action is no longer awaiting approval");
    return { id: parsed.data.id };
  });
}

export async function createTelegramLinkAction(): Promise<
  ActionResult<{ code: string; expiresAt: string; deepLink: string | null }>
> {
  return run(async (userId) => {
    const generated = await createTelegramLinkCode(userId);
    await writeAudit(userId, {
      actor: "user",
      action: "autopilot.telegram_link_code",
    });
    return {
      code: generated.code,
      expiresAt: generated.expiresAt.toISOString(),
      deepLink: generated.deepLink,
    };
  });
}

export async function unlinkTelegramAction(): Promise<ActionResult<null>> {
  return run(async (userId) => {
    await unlinkTelegram(userId);
    await writeAudit(userId, { actor: "user", action: "autopilot.telegram_unlinked" });
    return null;
  });
}

export async function disconnectGmailAction(): Promise<ActionResult<null>> {
  return run(async (userId) => {
    await disconnectGmail(userId);
    await writeAudit(userId, { actor: "user", action: "autopilot.gmail_disconnected" });
    return null;
  });
}

export async function disconnectSocialAccountAction(
  input: unknown,
): Promise<ActionResult<{ id: string }>> {
  const parsed = idInput.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid", message: "invalid account id" };
  return run(async (userId) => {
    await disconnectSocialAccount(userId, parsed.data.id);
    await writeAudit(userId, {
      actor: "user",
      action: "autopilot.social_disconnected",
      detail: { accountId: parsed.data.id },
    });
    return { id: parsed.data.id };
  });
}

const createPostInput = z.object({
  accountId: z.string().trim().min(1).max(80),
  body: z.string().trim().min(1).max(5_000),
  templateKey: z.string().trim().max(80).optional(),
  scheduledFor: z.string().datetime().optional(),
});

export async function createSocialPostAction(
  input: unknown,
): Promise<ActionResult<{ id: string; status: string }>> {
  const parsed = createPostInput.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid", message: "invalid post input" };
  return run(async (userId) => {
    const post = await createSocialPost(userId, {
      accountId: parsed.data.accountId,
      body: parsed.data.body,
      templateKey: parsed.data.templateKey || null,
      scheduledFor: parsed.data.scheduledFor ? new Date(parsed.data.scheduledFor) : null,
    });
    await writeAudit(userId, {
      actor: "user",
      action: "autopilot.social_post_created",
      targetType: "social_post",
      targetId: post.id,
      detail: { status: post.status, provider: post.provider },
    });
    return { id: post.id, status: post.status };
  });
}

const scheduleInput = z.object({
  id: z.string().trim().min(1).max(80),
  scheduledFor: z.string().datetime(),
});

export async function scheduleSocialPostAction(
  input: unknown,
): Promise<ActionResult<{ id: string; status: string }>> {
  const parsed = scheduleInput.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid", message: "invalid schedule input" };
  return run(async (userId) => {
    const post = await scheduleSocialPost(
      userId,
      parsed.data.id,
      new Date(parsed.data.scheduledFor),
    );
    if (!post) throw new Error("post cannot be scheduled");
    return { id: post.id, status: post.status };
  });
}

export async function cancelSocialPostAction(
  input: unknown,
): Promise<ActionResult<{ id: string }>> {
  const parsed = idInput.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid", message: "invalid post id" };
  return run(async (userId) => {
    const post = await cancelSocialPost(userId, parsed.data.id);
    if (!post) throw new Error("post cannot be cancelled");
    return { id: post.id };
  });
}

export async function undoSocialPostAction(input: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = idInput.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid", message: "invalid post id" };
  return run(async (userId) => {
    const result = await undoSocialPost(userId, parsed.data.id);
    if (!result.ok) throw new Error(result.error ?? "could not undo post");
    return { id: parsed.data.id };
  });
}

export async function runEmailTriageAction(): Promise<
  ActionResult<{
    processed: number;
    tasksCreated: number;
    jobUpdates: number;
    draftsCreated: number;
    tagged: number;
    labelsApplied: number;
    skipped?: string;
  }>
> {
  return run(async (userId) => {
    const result = await triageGmailInbox(userId);
    if (result.skipped) {
      return {
        processed: 0,
        tasksCreated: 0,
        jobUpdates: 0,
        draftsCreated: 0,
        tagged: 0,
        labelsApplied: 0,
        skipped: result.skipped,
      };
    }
    return {
      processed: result.processed,
      tasksCreated: result.tasksCreated,
      jobUpdates: result.jobUpdates,
      draftsCreated: result.draftsCreated,
      tagged: result.tagged,
      labelsApplied: result.labelsApplied,
    };
  });
}

/**
 * Manually apply Gmail labels to already-triaged messages (ADR-158). Explicit user action only;
 * requires label-write-back capability and reuses the audited add-only label path. Batches the
 * newest eligible messages (service caps at 25 by default / 100 max).
 */
export async function syncGmailLabelsAction(): Promise<
  ActionResult<{
    skipped?: string;
    eligible: number;
    labeled: number;
    failures: number;
    remaining: number;
  }>
> {
  return run(async (userId) => {
    const result = await syncTriagedGmailLabels(userId);
    if (result.labeled > 0 || result.failures > 0) {
      await writeAudit(userId, {
        actor: "user",
        action: "autopilot.gmail_labels_synced",
        detail: {
          eligible: result.eligible,
          labeled: result.labeled,
          failures: result.failures,
          remaining: result.remaining,
        },
      });
    }
    return {
      ...(result.skipped ? { skipped: result.skipped } : {}),
      eligible: result.eligible,
      labeled: result.labeled,
      failures: result.failures,
      remaining: result.remaining,
    };
  });
}
