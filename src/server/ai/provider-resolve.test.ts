/** @vitest-environment node */
import { rmSync } from "node:fs";

import { generateText } from "ai";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const DB_FILE = `.data/ai-resolve-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { migrate } = await import("drizzle-orm/libsql/migrator");
const { db } = await import("@/server/db");
const { users } = await import("@/server/db/schema");
const { saveCredential } = await import("./credentials");
const { aiPrefsSchema } = await import("./prefs");
const { resolveModel } = await import("./providers");
const { opencodeSessionId } = await import("./opencode");

const USER = "01HRESOLVE0000000000000001";

const chatCompletion = (model: string, content: string) =>
  JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 1,
    model,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
  });

const anthropicMessage = (model: string, content: string) =>
  JSON.stringify({
    id: "msg_test",
    type: "message",
    role: "assistant",
    model,
    content: [{ type: "text", text: content }],
    stop_reason: "end_turn",
    usage: { input_tokens: 3, output_tokens: 1 },
  });

function stubFetch(body: string) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    calls.push({ url: String(input), init: init as RequestInit });
    return new Response(body, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { calls, spy };
}

afterEach(() => vi.restoreAllMocks());

describe("resolveModel with registry providers (ADR-154/155)", () => {
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./drizzle" });
    await db.insert(users).values({
      id: USER,
      email: "resolve@example.test",
      name: "Resolve",
      created_at: new Date(),
      updated_at: new Date(),
    });
  });

  it("resolves a BYO OpenCode key and sends the stable session header", async () => {
    await saveCredential(USER, {
      provider: "opencode",
      key: "oc-test-key-00000001",
      model: "deepseek-v4.1-flash",
    });
    const prefs = aiPrefsSchema.parse({ provider: "opencode" });
    const resolved = await resolveModel(USER, prefs);
    expect(resolved).toMatchObject({
      provider: "opencode",
      modelId: "deepseek-v4.1-flash",
      source: "byo",
    });

    const { calls, spy } = stubFetch(chatCompletion("deepseek-v4.1-flash", "ok"));
    await generateText({ model: resolved!.model, prompt: "say ok" });
    spy.mockRestore();
    expect(calls[0]!.url).toBe("https://opencode.ai/inference/openai/v1/chat/completions");
    expect(new Headers(calls[0]!.init?.headers).get("x-opencode-session")).toBe(
      opencodeSessionId(USER),
    );
  });

  it("uses the persisted Command Code catalog shape rather than the model-name heuristic", async () => {
    await saveCredential(USER, {
      provider: "commandcode",
      key: "cmd-test-key-00000001",
      model: "claude-sonnet-4-6",
    });
    const prefs = aiPrefsSchema.parse({
      provider: "commandcode",
      model: "claude-sonnet-4-6",
      modelShape: { model: "claude-sonnet-4-6", shape: "openai" },
    });
    const resolved = await resolveModel(USER, prefs);
    expect(resolved).toMatchObject({ provider: "commandcode", source: "byo" });

    const { calls, spy } = stubFetch(chatCompletion("claude-sonnet-4-6", "ok"));
    await generateText({ model: resolved!.model, prompt: "say ok" });
    spy.mockRestore();
    expect(calls[0]!.url).toBe("https://api.commandcode.ai/provider/v1/chat/completions");
  });

  it("ignores a stale shape bound to a different model", async () => {
    const prefs = aiPrefsSchema.parse({
      provider: "commandcode",
      model: "claude-opus-5",
      modelShape: { model: "claude-sonnet-4-6", shape: "openai" },
    });
    const resolved = await resolveModel(USER, prefs);
    expect(resolved).toMatchObject({ provider: "commandcode", modelId: "claude-opus-5" });
    const { calls, spy } = stubFetch(anthropicMessage("claude-opus-5", "ok"));
    await generateText({ model: resolved!.model, prompt: "say ok" });
    spy.mockRestore();
    // Stale shape ignored; the naming heuristic sends Claude to /messages.
    expect(calls[0]!.url).toBe("https://api.commandcode.ai/provider/v1/messages");
  });

  it("uses a user-saved custom endpoint and wire shape, and refuses a blocked stored URL", async () => {
    await saveCredential(USER, {
      provider: "compatible",
      key: "custom-key-000000001",
      model: "my-model",
      baseUrl: "https://llm.example.com/v1",
      apiShape: "openai",
    });
    const prefs = aiPrefsSchema.parse({ provider: "compatible", model: "my-model" });
    const resolved = await resolveModel(USER, prefs);
    expect(resolved).toMatchObject({ provider: "compatible", source: "byo" });
    const { calls, spy } = stubFetch(chatCompletion("my-model", "ok"));
    await generateText({ model: resolved!.model, prompt: "say ok" });
    spy.mockRestore();
    expect(calls[0]!.url).toBe("https://llm.example.com/v1/chat/completions");

    // A row written around the save guard (embedded credentials) must not be used at request time.
    await saveCredential(USER, {
      provider: "compatible",
      key: "custom-key-000000001",
      model: "my-model",
      baseUrl: "https://user:pass@llm.example.com/v1",
      apiShape: "openai",
    });
    await expect(resolveModel(USER, prefs)).resolves.toBeNull();
  });
});
