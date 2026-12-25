import type { TriageCategory, TriageResult } from "./triage";

/**
 * Local email tag vocabulary (ADR-156). Tags live in LifeOS (`gmail_messages.tags`) and do not
 * mutate Gmail: applying Gmail labels on messages would require the restricted `gmail.modify`
 * scope, which is deliberately not requested under the minimum-OAuth rule.
 */

export const EMAIL_TAGS = [
  "needs-reply",
  "deadline",
  "job",
  "worth-knowing",
  "skipped",
  "task-created",
  "job-updated",
  "draft-created",
  "ai-triaged",
] as const;

export type EmailTag = (typeof EMAIL_TAGS)[number];

export function isEmailTag(value: string): value is EmailTag {
  return (EMAIL_TAGS as readonly string[]).includes(value);
}

/** Parse stored JSON liberally: unknown/corrupt values are dropped, never thrown. */
export function parseEmailTags(raw: string | null | undefined): EmailTag[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: EmailTag[] = [];
    for (const value of parsed) {
      if (typeof value === "string" && isEmailTag(value) && !out.includes(value)) out.push(value);
    }
    return out;
  } catch {
    return [];
  }
}

export function serializeEmailTags(tags: readonly EmailTag[]): string {
  const unique = [...new Set(tags)];
  return JSON.stringify(unique);
}

export function categoryTag(category: TriageCategory): EmailTag {
  switch (category) {
    case "needs_reply":
      return "needs-reply";
    case "deadline":
      return "deadline";
    case "job":
      return "job";
    case "worth_knowing":
      return "worth-knowing";
    case "skip":
      return "skipped";
  }
}

export interface TagActionFlags {
  taskCreated: boolean;
  jobUpdated: boolean;
  draftCreated: boolean;
}

/** Derive the local tag list for a stored triaged row (ADR-156/158), for backfills of older rows. */
export function deriveTagsForStoredMessage(row: {
  tags: string | null;
  triage_category: string | null;
  triage_json: string | null;
  card_id: string | null;
  application_id: string | null;
  draft_id: string | null;
}): EmailTag[] {
  const stored = parseEmailTags(row.tags);
  if (stored.length > 0) return stored;
  const tags: EmailTag[] = [];
  const category = row.triage_category;
  if (
    category === "needs_reply" ||
    category === "deadline" ||
    category === "job" ||
    category === "worth_knowing" ||
    category === "skip"
  ) {
    tags.push(categoryTag(category));
  }
  if (row.card_id) tags.push("task-created");
  if (row.application_id) tags.push("job-updated");
  if (row.draft_id) tags.push("draft-created");
  if (row.triage_json) {
    try {
      const parsed = JSON.parse(row.triage_json) as { source?: unknown };
      if (parsed.source === "ai") tags.push("ai-triaged");
    } catch {
      // Malformed historical triage JSON: leave the derivable tags only.
    }
  }
  return [...new Set(tags)];
}

/** Deterministic tag list for a triaged message, in vocabulary order. */
export function tagsForTriage(triage: TriageResult, flags: TagActionFlags): EmailTag[] {
  const tags: EmailTag[] = [categoryTag(triage.category)];
  if (flags.taskCreated) tags.push("task-created");
  if (flags.jobUpdated) tags.push("job-updated");
  if (flags.draftCreated) tags.push("draft-created");
  if (triage.source === "ai") tags.push("ai-triaged");
  return [...new Set(tags)];
}
