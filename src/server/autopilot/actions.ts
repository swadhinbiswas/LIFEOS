import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { z } from "zod";

import { newId } from "@/lib/id";
import { dayKeyInTimeZone, endOfDayInTimeZone, startOfDayInTimeZone } from "@/lib/timezone";
import { writeAudit } from "@/server/ai/audit";
import { db } from "@/server/db";
import { audit_log, autopilot_actions } from "@/server/db/schema";

import {
  evaluatePolicy,
  type PolicyDecision,
  type PolicySettings,
  type PolicyUsage,
} from "./policy";
import { getAutopilotSettings, type AutopilotSettings } from "./settings";

/**
 * Policy-evaluated actions and the approval queue (ADR-147/151).
 *
 * `evaluateAndRecordAction` runs the pure policy with the user's allowlists and today's usage,
 * then writes an `autopilot_actions` row. Auto/limited-allowed rows start as `approved` ready for
 * the caller's executor; queued rows are `awaiting_approval` and never block other work. Every
 * state change is also written to the shared audit trail.
 */

export type ActionRow = typeof autopilot_actions.$inferSelect;
export type ActionStatus =
  "awaiting_approval" | "approved" | "rejected" | "executed" | "failed" | "undone" | "expired";

export const actionPayloadSchema = z.record(z.string(), z.unknown());

export function policySettingsFrom(settings: AutopilotSettings): PolicySettings {
  return {
    allowedRecipients: settings.allowedRecipients,
    allowedTemplates: settings.allowedTemplates,
    allowedAccounts: settings.allowedAccounts,
    dailySendCap: settings.dailySendCap,
    dailyPublishCap: settings.dailyPublishCap,
    undoWindowMinutes: settings.undoWindowMinutes,
  };
}

/** How many limited actions have executed today in the user's local day (ADR-147). */
export async function usageForPolicy(
  userId: string,
  now: Date = new Date(),
  timeZone = "UTC",
): Promise<PolicyUsage> {
  const day = dayKeyInTimeZone(now, timeZone);
  const from = startOfDayInTimeZone(day, timeZone);
  const to = endOfDayInTimeZone(day, timeZone);
  const rows = await db
    .select({ action: autopilot_actions.action, count: sql<number>`count(*)` })
    .from(autopilot_actions)
    .where(
      and(
        eq(autopilot_actions.user_id, userId),
        eq(autopilot_actions.status, "executed"),
        gte(autopilot_actions.executed_at, from),
        lt(autopilot_actions.executed_at, to),
        sql`${autopilot_actions.action} in ('email.send', 'social.publish')`,
      ),
    )
    .groupBy(autopilot_actions.action);
  let sendsToday = 0;
  let publishesToday = 0;
  for (const row of rows) {
    if (row.action === "email.send") sendsToday = Number(row.count);
    if (row.action === "social.publish") publishesToday = Number(row.count);
  }
  return { sendsToday, publishesToday };
}

export interface EvaluateActionInput {
  action: string;
  source: string;
  summary: string;
  payload?: Record<string, unknown>;
  templateKey?: string | null;
  recipient?: string | null;
  accountId?: string | null;
  providerSupportsUndo?: boolean;
  dedupeKey?: string | null;
  now?: Date;
  timeZone?: string;
}

export interface EvaluatedAction {
  row: ActionRow;
  decision: PolicyDecision;
  /** True when a new row was created; false when the dedupe key returned an existing one. */
  created: boolean;
  /** True when policy allowed it to run without human approval. */
  mayExecute: boolean;
}

async function findByDedupe(userId: string, dedupeKey: string): Promise<ActionRow | null> {
  const [row] = await db
    .select()
    .from(autopilot_actions)
    .where(and(eq(autopilot_actions.user_id, userId), eq(autopilot_actions.dedupe_key, dedupeKey)))
    .limit(1);
  return row ?? null;
}

/**
 * Evaluate the policy and record the action. Idempotent on `dedupeKey`: a repeat returns the
 * existing row and never creates a second approval item or side effect.
 */
export async function evaluateAndRecordAction(
  userId: string,
  input: EvaluateActionInput,
): Promise<EvaluatedAction> {
  const now = input.now ?? new Date();
  const dedupeKey = input.dedupeKey?.trim() || null;
  if (dedupeKey) {
    const existing = await findByDedupe(userId, dedupeKey);
    if (existing) {
      return {
        row: existing,
        decision: {
          action: existing.action,
          tier:
            existing.classification === "auto"
              ? "auto"
              : existing.classification === "limited"
                ? "limited"
                : "queue",
          classification:
            existing.classification === "auto"
              ? "auto"
              : existing.classification === "limited"
                ? "limited"
                : "queue",
          decision: existing.status === "awaiting_approval" ? "queue" : "allow",
          requiresApproval: existing.status === "awaiting_approval",
          reason: existing.reason ?? "existing action",
          label: existing.action,
        },
        created: false,
        mayExecute: false,
      };
    }
  }

  const settings = await getAutopilotSettings(userId);
  const usage = await usageForPolicy(userId, now, input.timeZone ?? "UTC");
  const decision = evaluatePolicy({
    action: input.action,
    templateKey: input.templateKey,
    recipient: input.recipient,
    accountId: input.accountId,
    settings: policySettingsFrom(settings),
    usage,
    providerSupportsUndo: input.providerSupportsUndo,
  });

  const nowRow = {
    id: newId(),
    user_id: userId,
    action: input.action,
    source: input.source,
    classification: decision.classification,
    status: decision.decision === "allow" ? "approved" : "awaiting_approval",
    summary: input.summary.slice(0, 500),
    reason: decision.reason,
    template_key: input.templateKey ?? null,
    recipient: input.recipient ?? null,
    account_id: input.accountId ?? null,
    payload: JSON.stringify(input.payload ?? {}),
    dedupe_key: dedupeKey,
    created_at: now,
    updated_at: now,
  };

  const [inserted] = await db
    .insert(autopilot_actions)
    .values(nowRow)
    .onConflictDoNothing({ target: [autopilot_actions.user_id, autopilot_actions.dedupe_key] })
    .returning();

  if (!inserted) {
    // Lost a race with another identical request: return the winner, never run twice.
    const existing = dedupeKey ? await findByDedupe(userId, dedupeKey) : null;
    if (!existing) throw new Error("action insert conflicted without an existing row");
    return {
      row: existing,
      decision: { ...decision, decision: "queue", requiresApproval: true },
      created: false,
      mayExecute: false,
    };
  }

  await writeAudit(userId, {
    actor: "autopilot",
    action: "autopilot.action.created",
    targetType: "autopilot_action",
    targetId: inserted.id,
    detail: {
      action: inserted.action,
      classification: inserted.classification,
      status: inserted.status,
      reason: inserted.reason,
    },
  });

  return {
    row: inserted,
    decision,
    created: true,
    mayExecute: decision.decision === "allow",
  };
}

/** Record an action that already ran under an AUTO rule (task create, draft, pipeline update). */
export async function recordExecutedAction(
  userId: string,
  input: {
    action: string;
    source: string;
    summary: string;
    payload?: Record<string, unknown>;
    result?: unknown;
    dedupeKey?: string | null;
    now?: Date;
    templateKey?: string | null;
    recipient?: string | null;
    accountId?: string | null;
    classification?: "auto" | "limited";
    reason?: string;
    undoDeadline?: Date | null;
  },
): Promise<ActionRow | null> {
  const now = input.now ?? new Date();
  const dedupeKey = input.dedupeKey?.trim() || null;
  if (dedupeKey) {
    const existing = await findByDedupe(userId, dedupeKey);
    if (existing) return existing;
  }
  const [row] = await db
    .insert(autopilot_actions)
    .values({
      id: newId(),
      user_id: userId,
      action: input.action,
      source: input.source,
      classification: input.classification ?? "auto",
      status: "executed",
      summary: input.summary.slice(0, 500),
      reason: input.reason ?? "auto action",
      template_key: input.templateKey ?? null,
      recipient: input.recipient ?? null,
      account_id: input.accountId ?? null,
      payload: JSON.stringify(input.payload ?? {}),
      result: input.result === undefined ? null : JSON.stringify(input.result).slice(0, 8_000),
      dedupe_key: dedupeKey,
      undo_deadline: input.undoDeadline ?? null,
      executed_at: now,
      created_at: now,
      updated_at: now,
    })
    .onConflictDoNothing({ target: [autopilot_actions.user_id, autopilot_actions.dedupe_key] })
    .returning();
  if (row) {
    await writeAudit(userId, {
      actor: "autopilot",
      action: "autopilot.action.executed",
      targetType: "autopilot_action",
      targetId: row.id,
      detail: { action: row.action, source: row.source, classification: row.classification },
    });
  }
  return row ?? null;
}

export async function getAction(userId: string, id: string): Promise<ActionRow | null> {
  const [row] = await db
    .select()
    .from(autopilot_actions)
    .where(and(eq(autopilot_actions.id, id), eq(autopilot_actions.user_id, userId)))
    .limit(1);
  return row ?? null;
}

export async function listApprovalQueue(userId: string, limit = 50): Promise<ActionRow[]> {
  return db
    .select()
    .from(autopilot_actions)
    .where(
      and(eq(autopilot_actions.user_id, userId), eq(autopilot_actions.status, "awaiting_approval")),
    )
    .orderBy(desc(autopilot_actions.created_at))
    .limit(Math.min(limit, 200));
}

export async function listRecentActions(userId: string, limit = 50): Promise<ActionRow[]> {
  return db
    .select()
    .from(autopilot_actions)
    .where(eq(autopilot_actions.user_id, userId))
    .orderBy(desc(autopilot_actions.created_at))
    .limit(Math.min(limit, 200));
}

export async function approveAction(
  userId: string,
  id: string,
  now: Date = new Date(),
): Promise<ActionRow | null> {
  const [row] = await db
    .update(autopilot_actions)
    .set({ status: "approved", approved_at: now, updated_at: now })
    .where(
      and(
        eq(autopilot_actions.id, id),
        eq(autopilot_actions.user_id, userId),
        eq(autopilot_actions.status, "awaiting_approval"),
      ),
    )
    .returning();
  if (!row) return null;
  await writeAudit(userId, {
    actor: "user",
    action: "autopilot.action.approved",
    targetType: "autopilot_action",
    targetId: row.id,
    detail: { action: row.action },
  });
  return row;
}

export async function rejectAction(
  userId: string,
  id: string,
  reason = "rejected by user",
  now: Date = new Date(),
): Promise<ActionRow | null> {
  const [row] = await db
    .update(autopilot_actions)
    .set({ status: "rejected", reason, updated_at: now })
    .where(
      and(
        eq(autopilot_actions.id, id),
        eq(autopilot_actions.user_id, userId),
        eq(autopilot_actions.status, "awaiting_approval"),
      ),
    )
    .returning();
  if (!row) return null;
  await writeAudit(userId, {
    actor: "user",
    action: "autopilot.action.rejected",
    targetType: "autopilot_action",
    targetId: row.id,
    detail: { action: row.action, reason },
  });
  return row;
}

export async function markActionExecuted(
  userId: string,
  id: string,
  options: { result?: unknown; undoDeadline?: Date | null; now?: Date } = {},
): Promise<ActionRow | null> {
  const now = options.now ?? new Date();
  const [row] = await db
    .update(autopilot_actions)
    .set({
      status: "executed",
      executed_at: now,
      result: options.result === undefined ? null : JSON.stringify(options.result).slice(0, 8_000),
      undo_deadline: options.undoDeadline ?? null,
      error: null,
      updated_at: now,
    })
    .where(
      and(
        eq(autopilot_actions.id, id),
        eq(autopilot_actions.user_id, userId),
        eq(autopilot_actions.status, "approved"),
      ),
    )
    .returning();
  if (!row) return null;
  await writeAudit(userId, {
    actor: "autopilot",
    action: "autopilot.action.executed",
    targetType: "autopilot_action",
    targetId: row.id,
    detail: { action: row.action, classification: row.classification },
  });
  return row;
}

export async function markActionFailed(
  userId: string,
  id: string,
  error: string,
  now: Date = new Date(),
): Promise<ActionRow | null> {
  const [row] = await db
    .update(autopilot_actions)
    .set({ status: "failed", error: error.slice(0, 1_000), updated_at: now })
    .where(
      and(
        eq(autopilot_actions.id, id),
        eq(autopilot_actions.user_id, userId),
        sql`${autopilot_actions.status} in ('approved', 'awaiting_approval')`,
      ),
    )
    .returning();
  if (row) {
    await writeAudit(userId, {
      actor: "autopilot",
      action: "autopilot.action.failed",
      targetType: "autopilot_action",
      targetId: row.id,
      detail: { action: row.action, error: row.error },
    });
  }
  return row ?? null;
}

export async function markActionUndone(
  userId: string,
  id: string,
  now: Date = new Date(),
): Promise<ActionRow | null> {
  const [row] = await db
    .update(autopilot_actions)
    .set({ status: "undone", undone_at: now, updated_at: now })
    .where(
      and(
        eq(autopilot_actions.id, id),
        eq(autopilot_actions.user_id, userId),
        eq(autopilot_actions.status, "executed"),
      ),
    )
    .returning();
  if (row) {
    await writeAudit(userId, {
      actor: "user",
      action: "autopilot.action.undone",
      targetType: "autopilot_action",
      targetId: row.id,
      detail: { action: row.action },
    });
  }
  return row ?? null;
}

/** Recent activity from both the action log and the shared audit trail (dashboard). */
export async function listAutopilotActivity(
  userId: string,
  limit = 50,
): Promise<Array<{ id: string; actor: string; action: string; detail: string | null; at: Date }>> {
  const [actions, audits] = await Promise.all([
    db
      .select()
      .from(autopilot_actions)
      .where(eq(autopilot_actions.user_id, userId))
      .orderBy(desc(autopilot_actions.created_at))
      .limit(limit),
    db
      .select({
        id: audit_log.id,
        actor: audit_log.actor,
        action: audit_log.action,
        detail: audit_log.detail,
        created_at: audit_log.created_at,
      })
      .from(audit_log)
      .where(and(eq(audit_log.user_id, userId), eq(audit_log.actor, "autopilot")))
      .orderBy(desc(audit_log.created_at))
      .limit(limit),
  ]);
  const rows = [
    ...actions.map((row) => ({
      id: `action:${row.id}`,
      actor: row.source,
      action: `${row.action} · ${row.status}`,
      detail: row.summary || row.reason,
      at: row.created_at,
    })),
    ...audits.map((row) => ({
      id: `audit:${row.id}`,
      actor: row.actor,
      action: row.action,
      detail: row.detail,
      at: row.created_at,
    })),
  ];
  return rows.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit);
}
