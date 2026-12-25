import { telegramConfigured } from "@/env";
import { usageThisMonth, usageToday, defaultDailyBudgetLimits } from "@/server/ai/usage";
import { getGmailConnectionView, type GmailConnectionView } from "@/server/gmail/connections";
import { parseEmailTags } from "@/server/gmail/tags";
import { listGmailDrafts, listTriagedMessages } from "@/server/gmail/triage";
import { getTimeZone } from "@/server/settings";
import { listSocialAccounts, type SocialAccountView } from "@/server/social/accounts";
import { listSocialPosts, type SocialPostView } from "@/server/social/posts";
import { socialProviderConfigured } from "@/server/social/oauth";
import { getTelegramLink } from "@/server/telegram";

import {
  listApprovalQueue,
  listAutopilotActivity,
  listRecentActions,
  usageForPolicy,
  type ActionRow,
} from "./actions";
import { listRecentErrors } from "./jobs";
import { queueDepth } from "./scheduler";
import {
  getAutopilotSettings,
  globalKillSwitchOn,
  isPaused,
  type AutopilotSettings,
} from "./settings";

/**
 * One read model for `/autopilot` (ADR-151). Every value is tenant-scoped and safe to hand to a
 * client component: no tokens, ciphertext, or raw payloads containing secrets.
 */

export interface ActionView {
  id: string;
  action: string;
  source: string;
  classification: string;
  status: string;
  summary: string;
  reason: string | null;
  templateKey: string | null;
  recipient: string | null;
  accountId: string | null;
  createdAt: string;
  undoDeadline: string | null;
}

const toActionView = (row: ActionRow): ActionView => ({
  id: row.id,
  action: row.action,
  source: row.source,
  classification: row.classification,
  status: row.status,
  summary: row.summary,
  reason: row.reason,
  templateKey: row.template_key,
  recipient: row.recipient,
  accountId: row.account_id,
  createdAt: row.created_at.toISOString(),
  undoDeadline: row.undo_deadline ? new Date(row.undo_deadline).toISOString() : null,
});

export interface SocialPostAdminView {
  id: string;
  accountId: string;
  provider: string;
  handle: string;
  body: string;
  templateKey: string | null;
  status: string;
  scheduledFor: string | null;
  publishedAt: string | null;
  externalPostId: string | null;
  error: string | null;
  undoAvailable: boolean;
  undoDeadline: string | null;
  createdAt: string;
}

const toPostView = (post: SocialPostView): SocialPostAdminView => ({
  id: post.id,
  accountId: post.account_id,
  provider: post.provider,
  handle: post.handle,
  body: post.body,
  templateKey: post.template_key,
  status: post.status,
  scheduledFor: post.scheduled_for ? new Date(post.scheduled_for).toISOString() : null,
  publishedAt: post.published_at ? new Date(post.published_at).toISOString() : null,
  externalPostId: post.external_post_id,
  error: post.error,
  undoAvailable: post.undoAvailable,
  undoDeadline: post.undo_deadline ? new Date(post.undo_deadline).toISOString() : null,
  createdAt: post.created_at.toISOString(),
});

export interface GmailDraftView {
  id: string;
  to: string;
  subject: string;
  status: string;
  remote: boolean;
  createdAt: string;
}

export interface TriagedMessageView {
  id: string;
  from: string;
  subject: string;
  category: string | null;
  summary: string | null;
  /** Local LifeOS organisation tags (ADR-156) — never a Gmail mutation. */
  tags: string[];
  receivedAt: string;
}

export interface AutopilotDashboard {
  settings: AutopilotSettings;
  paused: boolean;
  globalKillSwitch: boolean;
  gmail: GmailConnectionView;
  telegramConfigured: boolean;
  telegram: { linked: boolean; username: string | null; linkedAt: string | null } | null;
  socialAccounts: SocialAccountView[];
  socialConfigured: { x: boolean; linkedin: boolean };
  approvalQueue: ActionView[];
  recentActions: ActionView[];
  activity: Array<{ id: string; actor: string; action: string; detail: string | null; at: string }>;
  errors: Array<{ id: string; source: string; message: string; createdAt: string }>;
  queue: { queued: number; running: number };
  usage: {
    today: { runs: number; inputTokens: number; outputTokens: number; costMicros: number };
    month: { runs: number; inputTokens: number; outputTokens: number; costMicros: number };
    dailyLimits: { runs: number; costMicros: number };
    policyUsage: { sendsToday: number; publishesToday: number };
  };
  posts: SocialPostAdminView[];
  drafts: GmailDraftView[];
  triaged: TriagedMessageView[];
  generatedAt: string;
}

export async function getAutopilotDashboard(
  userId: string,
  now: Date = new Date(),
): Promise<AutopilotDashboard> {
  const timeZone = await getTimeZone(userId);
  const [
    settings,
    gmail,
    telegramLink,
    socialAccounts,
    approvalQueue,
    recentActions,
    activity,
    errors,
    queue,
    today,
    month,
    policyUsage,
    posts,
    draftRows,
    messageRows,
  ] = await Promise.all([
    getAutopilotSettings(userId),
    getGmailConnectionView(userId),
    getTelegramLink(userId),
    listSocialAccounts(userId),
    listApprovalQueue(userId, 50),
    listRecentActions(userId, 25),
    listAutopilotActivity(userId, 50),
    listRecentErrors(userId, 20),
    queueDepth(userId),
    usageToday(userId, now, timeZone),
    usageThisMonth(userId, now),
    usageForPolicy(userId, now, timeZone),
    listSocialPosts(userId, 25, now),
    listGmailDrafts(userId, 10),
    listTriagedMessages(userId, 10),
  ]);
  const defaultLimits = defaultDailyBudgetLimits();

  return {
    settings,
    paused: isPaused(settings),
    globalKillSwitch: globalKillSwitchOn(),
    gmail,
    telegramConfigured,
    telegram: telegramLink
      ? {
          linked: true,
          username: telegramLink.username,
          linkedAt: telegramLink.linkedAt,
        }
      : null,
    socialAccounts,
    socialConfigured: {
      x: socialProviderConfigured("x"),
      linkedin: socialProviderConfigured("linkedin"),
    },
    approvalQueue: approvalQueue.map(toActionView),
    recentActions: recentActions.map(toActionView),
    activity: activity.map((row) => ({
      id: row.id,
      actor: row.actor,
      action: row.action,
      detail: row.detail,
      at: row.at.toISOString(),
    })),
    errors: errors.map((row) => ({
      id: row.id,
      source: row.source,
      message: row.message,
      createdAt: row.createdAt.toISOString(),
    })),
    queue,
    usage: {
      today: {
        runs: today.runs,
        inputTokens: today.inputTokens,
        outputTokens: today.outputTokens,
        costMicros: today.costMicros,
      },
      month: {
        runs: month.runs,
        inputTokens: month.inputTokens,
        outputTokens: month.outputTokens,
        costMicros: month.costMicros,
      },
      dailyLimits: {
        runs: settings.dailyAiRuns || defaultLimits.runs,
        costMicros: settings.dailyAiBudgetMicros || defaultLimits.costMicros,
      },
      policyUsage,
    },
    posts: posts.map(toPostView),
    drafts: draftRows.map((row) => ({
      id: row.id,
      to: row.to_address,
      subject: row.subject,
      status: row.status,
      remote: Boolean(row.gmail_draft_id),
      createdAt: row.created_at.toISOString(),
    })),
    triaged: messageRows.map((row) => ({
      id: row.id,
      from: row.from_address,
      subject: row.subject,
      category: row.triage_category,
      summary: row.triage_summary,
      tags: parseEmailTags(row.tags),
      receivedAt: row.received_at.toISOString(),
    })),
    generatedAt: now.toISOString(),
  };
}
