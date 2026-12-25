import { and, eq, inArray } from "drizzle-orm";

import { newId } from "@/lib/id";
import { db } from "@/server/db";
import { gmail_labels } from "@/server/db/schema";

import type { GmailTransport } from "./client";
import type { EmailTag } from "./tags";

/**
 * Gmail label write-back (ADR-157). Only called when the connection explicitly granted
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
}

/**
 * Resolve cached/created label ids and add them to a Gmail message. Throws when the transport has
 * no label capability or the Gmail API fails; the caller records the failed AUTO action.
 */
export async function applyLabelsToMessage(
  userId: string,
  transport: GmailTransport,
  tags: readonly EmailTag[],
  gmailMessageId: string,
  now: Date = new Date(),
): Promise<AppliedLabels> {
  if (tags.length === 0) return { labelIds: [], labels: [] };
  if (!transport.listLabels || !transport.createLabel || !transport.addMessageLabels) {
    throw new Error("gmail label transport is unavailable");
  }

  const names = [...new Set(tags.map(gmailLabelName))];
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

  const labelIds = names.map((name) => ids.get(name)).filter((id): id is string => Boolean(id));
  await transport.addMessageLabels(gmailMessageId, labelIds);
  return { labelIds, labels: names };
}
