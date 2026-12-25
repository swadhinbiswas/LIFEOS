import { approveAction, markActionExecuted } from "@/server/autopilot/actions";
import { executeApprovedSocialPublish } from "@/server/social/posts";
import type { SocialTransport } from "@/server/social/providers";

/**
 * Approval-queue executor dispatch (ADR-147/151). Approving an action is the explicit human
 * override; each action verb has at most one executor. Actions without an automated executor are
 * recorded as approved-and-handled manually rather than pretending a side effect happened.
 */
export async function approveAutopilotAction(
  userId: string,
  actionId: string,
  options: { now?: Date; transport?: SocialTransport } = {},
): Promise<{ ok: boolean; error?: string }> {
  const now = options.now ?? new Date();
  const approved = await approveAction(userId, actionId, now);
  if (!approved) return { ok: false, error: "action is not awaiting approval" };

  if (approved.action === "social.publish") {
    return executeApprovedSocialPublish(userId, approved, { now, transport: options.transport });
  }

  await markActionExecuted(userId, approved.id, {
    result: { approvedByUser: true, manual: true },
    now,
  });
  return { ok: true };
}
