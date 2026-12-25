import { and, desc, eq, isNotNull, notExists, sql } from "drizzle-orm";

import { db } from "@/server/db";
import { autopilot_actions, gmail_messages } from "@/server/db/schema";
import { getTimeZone } from "@/server/settings";

import { runGmailAutoAction } from "./auto-action";
import { createGmailTransport, type GmailTransport } from "./client";
import { getGmailAccessToken, getGmailConnectionView } from "./connections";
import { applyLabelsToMessage, gmailLabelName } from "./labels";
import { deriveTagsForStoredMessage, parseEmailTags, serializeEmailTags } from "./tags";

/**
 * Manual label backfill for already-triaged mail (ADR-158). Runs only on an explicit user action,
 * requires the connection's granted label-write-back capability, and applies the same add-only
 * official Gmail label path with the same audited AUTO `data.tag` action key as live triage.
 * Already-acted messages (executed or failed `gmail:labels:<id>` rows) are excluded so repeat
 * clicks are idempotent and failed actions stay visible rather than being replayed silently.
 */

export type RelabelSkip = "not_connected" | "needs_reconnect" | "labels_off";

export interface RelabelSummary {
  ok: boolean;
  skipped?: RelabelSkip;
  /** Eligible processed messages with tags and no existing Gmail-label action. */
  eligible: number;
  labeled: number;
  failures: number;
  /** Eligible messages not attempted in this call because of the batch limit. */
  remaining: number;
}

export interface RelabelOptions {
  transport?: GmailTransport;
  /** Required when a test injects a transport; production derives this from granted scopes. */
  labelWriteBack?: boolean;
  now?: Date;
  limit?: number;
}

const empty = (skipped?: RelabelSkip): RelabelSummary => ({
  ok: true,
  ...(skipped ? { skipped } : {}),
  eligible: 0,
  labeled: 0,
  failures: 0,
  remaining: 0,
});

export async function syncTriagedGmailLabels(
  userId: string,
  options: RelabelOptions = {},
): Promise<RelabelSummary> {
  const now = options.now ?? new Date();
  let transport = options.transport ?? null;
  let capability = options.labelWriteBack ?? false;

  if (!transport) {
    const connection = await getGmailConnectionView(userId);
    if (!connection.connected) return empty("not_connected");
    if (!connection.labelWriteBack) return empty("labels_off");
    capability = true;
    const auth = await getGmailAccessToken(userId, now);
    if (!auth.ok) {
      return empty(auth.reason === "not_connected" ? "not_connected" : "needs_reconnect");
    }
    transport = createGmailTransport(auth.accessToken);
  }
  if (!capability) return empty("labels_off");

  const limit = Math.min(100, Math.max(1, options.limit ?? 25));
  // Filter acted messages and taggable rows in SQL *before* the window: excluding after
  // `.limit(200)` let newer labeled mail hide older eligible mail forever (ADR-159).
  const alreadyActed = db
    .select({ one: sql`1` })
    .from(autopilot_actions)
    .where(
      and(
        eq(autopilot_actions.user_id, userId),
        eq(autopilot_actions.action, "data.tag"),
        eq(autopilot_actions.dedupe_key, sql`'gmail:labels:' || ${gmail_messages.gmail_id}`),
      ),
    );
  const hasTaggableFields = sql`(${gmail_messages.tags} not in ('', '[]') or ${gmail_messages.triage_category} is not null or ${gmail_messages.card_id} is not null or ${gmail_messages.application_id} is not null or ${gmail_messages.draft_id} is not null)`;
  const rows = await db
    .select()
    .from(gmail_messages)
    .where(
      and(
        eq(gmail_messages.user_id, userId),
        isNotNull(gmail_messages.processed_at),
        hasTaggableFields,
        notExists(alreadyActed),
      ),
    )
    .orderBy(desc(gmail_messages.received_at))
    .limit(200);
  const eligible = rows
    .map((row) => ({
      row,
      key: `gmail:labels:${row.gmail_id}`,
      tags: deriveTagsForStoredMessage(row),
    }))
    .filter((entry) => entry.tags.length > 0);
  const batch = eligible.slice(0, limit);
  const timeZone = await getTimeZone(userId);
  let labeled = 0;
  let failures = 0;

  for (const item of batch) {
    try {
      // Old rows before ADR-156 may have empty tags; persist the derived tags locally so the
      // dashboard/filter agree with the label action. Never mutates Gmail directly here.
      if (parseEmailTags(item.row.tags).length === 0) {
        await db
          .update(gmail_messages)
          .set({ tags: serializeEmailTags(item.tags), updated_at: now })
          .where(and(eq(gmail_messages.id, item.row.id), eq(gmail_messages.user_id, userId)));
      }
      const action = await runGmailAutoAction(
        userId,
        {
          action: "data.tag",
          summary: `Applied Gmail labels: ${item.tags.map(gmailLabelName).join(", ")}`.slice(
            0,
            500,
          ),
          payload: {
            gmailId: item.row.gmail_id,
            tags: item.tags,
            destination: "gmail",
            manual: true,
          },
          dedupeKey: item.key,
          now,
          timeZone,
        },
        async () =>
          applyLabelsToMessage(
            userId,
            transport as GmailTransport,
            item.tags,
            item.row.gmail_id,
            now,
          ),
      );
      if (action.ok) labeled += 1;
      else if (!action.duplicate) failures += 1;
    } catch {
      failures += 1;
    }
  }

  return {
    ok: true,
    eligible: eligible.length,
    labeled,
    failures,
    remaining: Math.max(0, eligible.length - batch.length),
  };
}
