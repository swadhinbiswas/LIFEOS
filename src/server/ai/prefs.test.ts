import { describe, expect, it } from "vitest";

import { AI_PROVIDERS } from "./prefs";
import { aiPrefsSchema, parseAiPrefs } from "./prefs";

describe("ai preferences with provider catalog shape (adr-154)", () => {
  it("includes OpenCode and OpenCode Go in the provider enum", () => {
    expect(AI_PROVIDERS).toEqual(
      expect.arrayContaining(["opencode", "opencode-go", "commandcode", "compatible"]),
    );
  });

  it("keeps old preferences valid and parses a model-bound catalog shape", () => {
    expect(
      parseAiPrefs(JSON.stringify({ provider: "opencode", model: "big-pickle" })),
    ).toMatchObject({
      provider: "opencode",
      model: "big-pickle",
    });
    const parsed = aiPrefsSchema.parse({
      provider: "commandcode",
      model: "claude-sonnet-4-6",
      modelShape: { model: "claude-sonnet-4-6", shape: "openai" },
    });
    expect(parsed.modelShape).toEqual({ model: "claude-sonnet-4-6", shape: "openai" });
    // A malformed shape falls back to defaults rather than breaking every AI call.
    expect(
      parseAiPrefs(
        JSON.stringify({ provider: "commandcode", modelShape: { model: "x", shape: "bad" } }),
      ).modelShape,
    ).toBeUndefined();
  });
});
