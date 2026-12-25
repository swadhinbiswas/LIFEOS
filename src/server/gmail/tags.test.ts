import { describe, expect, it } from "vitest";

import {
  EMAIL_TAGS,
  categoryTag,
  deriveTagsForStoredMessage,
  isEmailTag,
  parseEmailTags,
  serializeEmailTags,
  tagsForTriage,
} from "./tags";

const baseTriage = {
  category: "job" as const,
  summary: "s",
  taskTitle: null,
  taskDescription: null,
  dueAt: null,
  jobStage: null,
  replyDraft: null,
  source: "heuristic" as const,
};

describe("local email tags (ADR-156)", () => {
  it("keeps a fixed vocabulary and maps every triage category", () => {
    expect(EMAIL_TAGS).toEqual(
      expect.arrayContaining([
        "needs-reply",
        "deadline",
        "job",
        "worth-knowing",
        "skipped",
        "task-created",
        "job-updated",
        "draft-created",
        "ai-triaged",
      ]),
    );
    expect(categoryTag("needs_reply")).toBe("needs-reply");
    expect(categoryTag("deadline")).toBe("deadline");
    expect(categoryTag("job")).toBe("job");
    expect(categoryTag("worth_knowing")).toBe("worth-knowing");
    expect(categoryTag("skip")).toBe("skipped");
    for (const tag of EMAIL_TAGS) expect(isEmailTag(tag)).toBe(true);
    expect(isEmailTag("gmail-important")).toBe(false);
  });

  it("builds deterministic tags including applied action tags and ai-triaged", () => {
    expect(
      tagsForTriage(
        { ...baseTriage, category: "needs_reply" },
        { taskCreated: true, jobUpdated: false, draftCreated: true },
      ),
    ).toEqual(["needs-reply", "task-created", "draft-created"]);

    expect(
      tagsForTriage(
        { ...baseTriage, source: "ai" },
        { taskCreated: true, jobUpdated: true, draftCreated: true },
      ),
    ).toEqual(["job", "task-created", "job-updated", "draft-created", "ai-triaged"]);

    expect(
      tagsForTriage(
        { ...baseTriage, category: "skip" },
        { taskCreated: false, jobUpdated: false, draftCreated: false },
      ),
    ).toEqual(["skipped"]);
  });

  it("serializes deduplicated tags and parses stored JSON liberally", () => {
    expect(serializeEmailTags(["job", "job", "task-created"])).toBe('["job","task-created"]');
    expect(parseEmailTags('["job","bogus","job","skipped"]')).toEqual(["job", "skipped"]);
    for (const bad of [null, undefined, "", "not json", "{}", "42", '["unknown-tag"]']) {
      expect(parseEmailTags(bad)).toEqual([]);
    }
  });

  it("derives tags for stored older rows from local tags first, then stored triage fields", () => {
    const base = {
      tags: null,
      triage_category: null,
      triage_json: null,
      card_id: null,
      application_id: null,
      draft_id: null,
    };
    // Existing local tags always win.
    expect(
      deriveTagsForStoredMessage({ ...base, tags: '["deadline"]', triage_category: "job" }),
    ).toEqual(["deadline"]);
    // Old row before ADR-156 with only triage_category + links + ai source.
    expect(
      deriveTagsForStoredMessage({
        ...base,
        triage_category: "job",
        card_id: "card-1",
        application_id: "app-1",
        draft_id: "draft-1",
        triage_json: JSON.stringify({ source: "ai" }),
      }),
    ).toEqual(["job", "task-created", "job-updated", "draft-created", "ai-triaged"]);
    expect(
      deriveTagsForStoredMessage({
        ...base,
        triage_category: "deadline",
        card_id: "card-1",
        triage_json: "not json",
      }),
    ).toEqual(["deadline", "task-created"]);
    expect(deriveTagsForStoredMessage({ ...base, triage_category: "unknown" })).toEqual([]);
  });
});
