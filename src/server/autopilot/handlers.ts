import { triageGmailInbox } from "@/server/gmail/triage";
import { publishSocialPost } from "@/server/social/posts";

import { deliverDueReminders, deliverEveningReview, deliverMorningBrief } from "./digests";
import type { JobHandlers } from "./jobs";

/**
 * The one map from job kind to handler (ADR-146). Each handler is a thin adapter over the same
 * services the dashboard and policy layer use; job failures throw so the queue retries with backoff.
 */
export function jobHandlers(): JobHandlers {
  return {
    "digest.morning": async (ctx) => {
      const result = await deliverMorningBrief(ctx.userId, ctx.now);
      if (result.skipped) return { note: `skipped: ${result.skipped}` };
      if (result.duplicate) return { note: "already delivered today" };
      await ctx.log("info", `morning brief delivered via ${result.channel}`, {
        day: result.day,
        channel: result.channel,
        sendOk: result.sendOk ?? null,
      });
      return { note: `delivered via ${result.channel}` };
    },

    "digest.evening": async (ctx) => {
      const result = await deliverEveningReview(ctx.userId, ctx.now);
      if (result.skipped) return { note: `skipped: ${result.skipped}` };
      if (result.duplicate) return { note: "already delivered today" };
      await ctx.log("info", `evening review delivered via ${result.channel}`, {
        day: result.day,
        channel: result.channel,
        sendOk: result.sendOk ?? null,
      });
      return { note: `delivered via ${result.channel}` };
    },

    "reminders.telegram": async (ctx) => {
      const result = await deliverDueReminders(ctx.userId, ctx.now);
      if (result.skipped) return { note: `skipped: ${result.skipped}` };
      await ctx.log(
        "info",
        `reminder sweep: ${result.created} notification(s), ${result.telegramSent} telegram message(s)`,
      );
      return { note: `${result.telegramSent} telegram reminder(s)` };
    },

    "email.triage": async (ctx) => {
      const result = await triageGmailInbox(ctx.userId, { now: ctx.now });
      // Transport/list failures return ok:false + skipped: the job must throw so the queue
      // retries them, before the genuine-skip branch below (ADR-159).
      if (!result.ok) throw new Error(result.skipped ?? "gmail triage failed");
      if (result.skipped) {
        await ctx.log("info", `email triage skipped: ${result.skipped}`);
        return { note: `skipped: ${result.skipped}` };
      }
      await ctx.log(
        "info",
        `triaged ${result.processed} email(s): ${result.tasksCreated} task(s), ${result.jobUpdates} job update(s), ${result.draftsCreated} draft(s), ${result.tagged} tagged, ${result.labelsApplied} label write-back(s), ai=${result.aiUsed}, failures=${result.failures}`,
      );
      return { note: `processed ${result.processed}` };
    },

    "social.publish": async (ctx) => {
      const postId = typeof ctx.payload.postId === "string" ? ctx.payload.postId : "";
      if (!postId) throw new Error("social.publish job is missing postId");
      const result = await publishSocialPost(ctx.userId, postId, { now: ctx.now });
      if (result.ok) {
        await ctx.log("info", `published social post ${postId}`, {
          externalPostId: result.externalPostId,
        });
        return { note: "published" };
      }
      if (result.status === "failed") throw new Error(result.error ?? "social publish failed");
      if (result.status === "queued") {
        await ctx.log("info", `social post ${postId} queued for approval`, {
          actionId: result.actionId,
          reason: result.error,
        });
        return { note: "queued for approval" };
      }
      await ctx.log("info", `social post ${postId} skipped: ${result.status}`, {
        error: result.error,
      });
      return { note: result.status };
    },
  };
}
