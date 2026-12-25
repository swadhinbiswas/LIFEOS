import { and, eq, inArray } from "drizzle-orm";

import { newId } from "@/lib/id";
import { db } from "@/server/db";
import { gmail_labels } from "@/server/db/schema";

import { GmailApiError, type GmailTransport } from "./client";
import type { EmailTag } from "./tags";

/**
 * Gmail label write-back (ADR-157/160). Only called when the connection explicitly granted
 * `gmail.modify` via the opt-in OAuth flow. Uses the official Gmail Labels API to find/create
 * `LifeOS/*` labels (cached in `gmail_labels`) and `messages.modify` with `addLabelIds` only:
 * LifeOS never removes labels, marks read, archives, deletes or sends mail.
 */

export const GMAIL_LABEL_PREFIX = "LifeOS/";

export const GMAIL_LABEL_NAMES: Record<EmailTag, string> = {
  "needs-reply": "LifeOS/Needs Reply",
  deadline: "LifeOS/Deadline",
  job: "LifeOS/Job",
  "worth-knowing": "LifeOS/Worth Knowing",
  skipped: "LifeOS/Skipped",
  "task-created": "LifeOS/Task Created",
  "job-updated": "LifeOS/Job Updated",
  "draft-created": "LifeOS/Draft Created",
  "ai-triaged": "LifeOS/AI Triaged",
};

export function gmailLabelName(tag: EmailTag): string {
  return GMAIL_LABEL_NAMES[tag];
}

export interface AppliedLabels {
  labelIds: string[];
  labels: string[];
  /** True when a stale cache entry was invalidated and the add succeeded on retry (ADR-160). */
  recovered?: boolean;
}

async function resolveLabelIds(
  userId: string,
  transport: GmailTransport,
  names: string[],
  now: Date,
): Promise<Map<string, string>> {
  if (!transport.listLabels || !transport.createLabel || !transport.addMessageLabels) {
    throw new Error("gmail label transport is unavailable");
  }
  const cached = await db
    .select()
    .from(gmail_labels)
    .where(and(eq(gmail_labels.user_id, userId), inArray(gmail_labels.name, names)));
  const ids = new Map(cached.map((row) => [row.name, row.gmail_label_id]));
  const missing = names.filter((name) => !ids.has(name));

  if (missing.length > 0) {
    const existing = await transport.listLabels();
    const byName = new Map(existing.map((label) => [label.name.toLowerCase(), label.id]));
    for (const name of missing) {
      let id = byName.get(name.toLowerCase());
      if (!id) {
        const created = await transport.createLabel(name);
        id = created.id;
        byName.set(name.toLowerCase(), id);
      }
      ids.set(name, id);
      await db
        .insert(gmail_labels)
        .values({
          id: newId(),
          user_id: userId,
          name,
          gmail_label_id: id,
          created_at: now,
          updated_at: now,
        })
        .onConflictDoUpdate({
          target: [gmail_labels.user_id, gmail_labels.name],
          set: { gmail_label_id: id, updated_at: now },
        });
    }
  }
  return ids;
}

/**
 * Resolve cached/created label ids and add them to a Gmail message. On a 400/404 from
 * `messages.modify` (stale cached label id after remote deletion, or label/message mismatch), the
 * rows for these labels are invalidated, re-resolved once and the add retried once (ADR-160).
 * Throws when the transport has no label capability or the Gmail API still fails.
 */
export async function applyLabelsToMessage(
  userId: string,
  transport: GmailTransport,
  tags: readonly EmailTag[],
  gmailMessageId: string,
  now: Date = new Date(),
): Promise<AppliedLabels> {
  if (tags.length === 0) return { labelIds: [], labels: [] };
  const names = [...new Set(tags.map(gmailLabelName))];
  let ids = await resolveLabelIds(userId, transport, names, now);
  const labelIds = () =>
    names.map((name) => ids.get(name)).filter((id): id is string => Boolean(id));

  try {
    await transport.addMessageLabels!(gmailMessageId, labelIds());
    return { labelIds: labelIds(), labels: names };
  } catch (error) {
    const recoverable =
      error instanceof GmailApiError && (error.status === 400 || error.status === 404);
    if (!recoverable) throw error;

    // Drop only this user's cached rows for the labels involved, then re-discover/create them.
    await db
      .delete(gmail_labels)
      .where(and(eq(gmail_labels.user_id, userId), inArray(gmail_labels.name, names)));
    ids = await resolveLabelIds(userId, transport, names, now);
    await transport.addMessageLabels!(gmailMessageId, labelIds());
    return { labelIds: labelIds(), labels: names, recovered: true };
  }
}
