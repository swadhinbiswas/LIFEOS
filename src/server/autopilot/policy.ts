/**
 * Autopilot policy engine (ADR-147, user policy).
 *
 * One pure, deterministic place that answers: may the agent do this on its own?
 *
 * - `auto`    — read, sort, tag, summarize, create/update tasks, remind, draft.
 * - `limited` — send/publish, allowed without a human only when the template and recipient/account
 *               are allowlisted, the daily cap has room, and an undo window is recorded where the
 *               provider supports it.
 * - `queue`   — payments, deletion, new recipients, job applications, legal/sensitive messages,
 *               account/password changes. Queued for approval and never blocks other work.
 *
 * Unknown actions fail closed to `queue`.
 */

export type PolicyTier = "auto" | "limited" | "queue";

export const AUTOPILOT_ACTIONS = [
  // AUTO — read, organize, plan, draft
  "data.read",
  "data.sort",
  "data.tag",
  "data.summarize",
  "task.create",
  "task.update",
  "reminder.send",
  "draft.create",
  "job.pipeline_update",
  "calendar.read",
  // AUTO WITH LIMITS — allowlisted templates/recipients, daily caps, undo where possible
  "email.send",
  "social.publish",
  // QUEUE — always needs a human, never blocks other work
  "payment.create",
  "data.delete",
  "email.send_new_recipient",
  "job.apply",
  "message.legal",
  "message.sensitive",
  "account.change",
  "password.change",
] as const;

export type AutopilotAction = (typeof AUTOPILOT_ACTIONS)[number];

export interface ActionPolicy {
  tier: PolicyTier;
  /** Short human explanation used in approval cards and audit entries. */
  label: string;
}

export const ACTION_POLICIES: Record<AutopilotAction, ActionPolicy> = {
  "data.read": { tier: "auto", label: "Read data" },
  "data.sort": { tier: "auto", label: "Sort data" },
  "data.tag": { tier: "auto", label: "Tag data" },
  "data.summarize": { tier: "auto", label: "Summarize" },
  "task.create": { tier: "auto", label: "Create task" },
  "task.update": { tier: "auto", label: "Update task" },
  "reminder.send": { tier: "auto", label: "Send reminder" },
  "draft.create": { tier: "auto", label: "Draft content" },
  "job.pipeline_update": { tier: "auto", label: "Update matched job pipeline" },
  "calendar.read": { tier: "auto", label: "Read calendar" },
  "email.send": { tier: "limited", label: "Send email from allowlist" },
  "social.publish": { tier: "limited", label: "Publish social post from allowlist" },
  "payment.create": { tier: "queue", label: "Payment needs approval" },
  "data.delete": { tier: "queue", label: "Deletion needs approval" },
  "email.send_new_recipient": { tier: "queue", label: "New recipient needs approval" },
  "job.apply": { tier: "queue", label: "Job application needs approval" },
  "message.legal": { tier: "queue", label: "Legal message needs approval" },
  "message.sensitive": { tier: "queue", label: "Sensitive message needs approval" },
  "account.change": { tier: "queue", label: "Account change needs approval" },
  "password.change": { tier: "queue", label: "Password change needs approval" },
};

export function isAutopilotAction(action: string): action is AutopilotAction {
  return Object.prototype.hasOwnProperty.call(ACTION_POLICIES, action);
}

export function classifyAction(action: string): { tier: PolicyTier; policy: ActionPolicy | null } {
  if (!isAutopilotAction(action)) return { tier: "queue", policy: null };
  const policy = ACTION_POLICIES[action];
  return { tier: policy.tier, policy };
}

/** The subset of `autopilot_settings` the policy needs; explicit so it is easy to test. */
export interface PolicySettings {
  allowedRecipients: string[];
  allowedTemplates: string[];
  allowedAccounts: string[];
  dailySendCap: number;
  dailyPublishCap: number;
  undoWindowMinutes: number;
}

export interface PolicyUsage {
  sendsToday: number;
  publishesToday: number;
}

export interface PolicyInput {
  action: string;
  templateKey?: string | null;
  recipient?: string | null;
  accountId?: string | null;
  settings: PolicySettings;
  usage: PolicyUsage;
  /** True when the executor can delete/unsend within the undo window. */
  providerSupportsUndo?: boolean;
}

export interface PolicyDecision {
  action: string;
  tier: PolicyTier;
  classification: PolicyTier;
  /** `allow` runs immediately; `queue` creates an approval-queue row and returns. */
  decision: "allow" | "queue";
  requiresApproval: boolean;
  reason: string;
  label: string;
  /** Set when a limited action may run and the provider can undo it; the caller stamps the date. */
  undoWindowMinutes?: number;
}

const norm = (value: string | null | undefined): string => (value ?? "").trim().toLowerCase();

const inAllowlist = (list: string[], value: string | null | undefined): boolean => {
  const needle = norm(value);
  if (!needle) return false;
  return list.some((entry) => norm(entry) === needle);
};

function limitedDecision(input: PolicyInput): PolicyDecision {
  const { action, settings, usage } = input;
  const base = {
    action,
    tier: "limited" as const,
    label: ACTION_POLICIES[action as AutopilotAction]?.label ?? "Limited action",
  };

  if (action === "email.send") {
    if (!inAllowlist(settings.allowedTemplates, input.templateKey)) {
      return {
        ...base,
        classification: "queue",
        decision: "queue",
        requiresApproval: true,
        reason: "template is not allowlisted",
      };
    }
    if (!inAllowlist(settings.allowedRecipients, input.recipient)) {
      return {
        ...base,
        classification: "queue",
        decision: "queue",
        requiresApproval: true,
        reason: "new recipient is not allowlisted",
      };
    }
    if (usage.sendsToday >= settings.dailySendCap) {
      return {
        ...base,
        classification: "queue",
        decision: "queue",
        requiresApproval: true,
        reason: "daily send cap reached",
      };
    }
    return {
      ...base,
      classification: "limited",
      decision: "allow",
      requiresApproval: false,
      reason: "allowlisted template and recipient within daily cap",
      ...(input.providerSupportsUndo && settings.undoWindowMinutes > 0
        ? { undoWindowMinutes: settings.undoWindowMinutes }
        : {}),
    };
  }

  // social.publish
  if (!inAllowlist(settings.allowedTemplates, input.templateKey)) {
    return {
      ...base,
      classification: "queue",
      decision: "queue",
      requiresApproval: true,
      reason: "template is not allowlisted",
    };
  }
  if (!inAllowlist(settings.allowedAccounts, input.accountId)) {
    return {
      ...base,
      classification: "queue",
      decision: "queue",
      requiresApproval: true,
      reason: "social account is not allowlisted",
    };
  }
  if (usage.publishesToday >= settings.dailyPublishCap) {
    return {
      ...base,
      classification: "queue",
      decision: "queue",
      requiresApproval: true,
      reason: "daily publish cap reached",
    };
  }
  return {
    ...base,
    classification: "limited",
    decision: "allow",
    requiresApproval: false,
    reason: "allowlisted template and account within daily cap",
    ...(input.providerSupportsUndo && settings.undoWindowMinutes > 0
      ? { undoWindowMinutes: settings.undoWindowMinutes }
      : {}),
  };
}

export function evaluatePolicy(input: PolicyInput): PolicyDecision {
  const { tier, policy } = classifyAction(input.action);
  if (!policy) {
    return {
      action: input.action,
      tier: "queue",
      classification: "queue",
      decision: "queue",
      requiresApproval: true,
      reason: "unrecognized action fails closed to approval",
      label: "Needs approval",
    };
  }

  if (tier === "auto") {
    return {
      action: input.action,
      tier,
      classification: "auto",
      decision: "allow",
      requiresApproval: false,
      reason: "auto action",
      label: policy.label,
    };
  }

  if (tier === "queue") {
    return {
      action: input.action,
      tier,
      classification: "queue",
      decision: "queue",
      requiresApproval: true,
      reason: policy.label,
      label: policy.label,
    };
  }

  return limitedDecision(input);
}
