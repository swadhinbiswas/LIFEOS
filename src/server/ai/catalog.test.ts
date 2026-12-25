/** @vitest-environment node */
import { describe, expect, it, vi } from "vitest";

import { fetchProviderCatalog } from "./catalog";
import {
  fetchOpenCodeModels,
  opencodeBaseUrl,
  opencodeModelsUrl,
  opencodeSessionId,
} from "./opencode";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("OpenCode endpoints and live model catalog (ADR-154)", () => {
  it("uses the documented pay-as-you-go and Go base/model-list URLs", () => {
    expect(opencodeBaseUrl("opencode")).toBe("https://opencode.ai/inference/openai/v1");
    expect(opencodeBaseUrl("opencode-go")).toBe("https://opencode.ai/inference/go/openai/v1");
    expect(opencodeModelsUrl("opencode")).toBe("https://opencode.ai/inference/v1/models");
    expect(opencodeModelsUrl("opencode-go")).toBe("https://opencode.ai/inference/go/v1/models");
  });

  it("derives a stable, hashed session id without sending the raw user id", () => {
    const first = opencodeSessionId("user-123");
    expect(first).toMatch(/^ses_[0-9a-f]{24}$/u);
    expect(opencodeSessionId("user-123")).toBe(first);
    expect(opencodeSessionId("user-456")).not.toBe(first);
    expect(first).not.toContain("user-123");
  });

  it("reads the official list, filters to chat models, sorts and sends optional bearer auth", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return json({
        object: "list",
        data: [
          { id: "zeta", name: "Zeta Chat", type: "chat" },
          { id: "embed", name: "Embedding", type: "embedding" },
          { id: "alpha", type: "chat" },
          { id: 42 },
        ],
      });
    }) as unknown as typeof fetch;

    const models = await fetchOpenCodeModels("opencode-go", "oc-secret", fetchImpl);
    expect(calls[0]!.url).toBe("https://opencode.ai/inference/go/v1/models");
    expect(new Headers(calls[0]!.init?.headers).get("authorization")).toBe("Bearer oc-secret");
    expect(models).toEqual([
      { id: "alpha", label: "alpha" },
      { id: "zeta", label: "Zeta Chat" },
    ]);

    const publicCalls: Array<{ url: string; init?: RequestInit }> = [];
    const publicFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      publicCalls.push({ url: String(input), init });
      return json({ data: [{ id: "big-pickle", type: "chat" }] });
    }) as unknown as typeof fetch;
    await fetchOpenCodeModels("opencode", null, publicFetch);
    expect(publicCalls[0]!.url).toBe("https://opencode.ai/inference/v1/models");
    expect(new Headers(publicCalls[0]!.init?.headers).has("authorization")).toBe(false);
  });

  it("returns [] on rejected keys, HTTP errors, malformed JSON and network errors", async () => {
    const failures: Array<typeof fetch> = [
      (async () => json({ error: "nope" }, 401)) as unknown as typeof fetch,
      (async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch,
      (async () => json({ data: "not-an-array" })) as unknown as typeof fetch,
      (async () => {
        throw new Error("ENOTFOUND");
      }) as unknown as typeof fetch,
    ];
    for (const fetchImpl of failures) {
      await expect(fetchOpenCodeModels("opencode", "k", fetchImpl)).resolves.toEqual([]);
    }
  });
});

describe("generic provider catalogs (ADR-154/155)", () => {
  it("maps Command Code catalog models to their catalog shape", async () => {
    const fetchImpl = vi.fn(async () =>
      json({
        data: [
          { id: "claude-sonnet-4-6", supported_endpoints: ["/v1/messages"] },
          { id: "deepseek/deepseek-v4-flash", supported_endpoints: ["/v1/chat/completions"] },
        ],
      }),
    ) as unknown as typeof fetch;
    const models = await fetchProviderCatalog(
      { provider: "commandcode", apiKey: "cmd-key" },
      fetchImpl,
    );
    expect(models).toEqual([
      { id: "claude-sonnet-4-6", shape: "anthropic" },
      { id: "deepseek/deepseek-v4-flash", shape: "openai" },
    ]);
    await expect(
      fetchProviderCatalog({ provider: "commandcode", apiKey: null }, fetchImpl),
    ).resolves.toEqual([]);
  });

  it("reads OpenCode and OpenCode Go through the shared catalog", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return json({ data: [{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" }] });
    }) as unknown as typeof fetch;

    const payg = await fetchProviderCatalog({ provider: "opencode", apiKey: "k" }, fetchImpl);
    expect(calls[0]).toBe("https://opencode.ai/inference/v1/models");
    expect(payg).toEqual([{ id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" }]);

    await fetchProviderCatalog({ provider: "opencode-go", apiKey: null }, fetchImpl);
    expect(calls[1]).toBe("https://opencode.ai/inference/go/v1/models");
  });

  it("reads a custom endpoint's models with the auth header for its API shape", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return json({ data: [{ id: "z-model" }, { id: "a-model", name: "A Model" }] });
    }) as unknown as typeof fetch;

    const openai = await fetchProviderCatalog(
      {
        provider: "compatible",
        apiKey: "custom-key",
        baseUrl: "https://llm.example.com/v1/",
        apiShape: "openai",
      },
      fetchImpl,
    );
    expect(calls[0]!.url).toBe("https://llm.example.com/v1/models");
    expect(new Headers(calls[0]!.init?.headers).get("authorization")).toBe("Bearer custom-key");
    expect(openai.map((m) => m.id)).toEqual(["a-model", "z-model"]);

    await fetchProviderCatalog(
      {
        provider: "compatible",
        apiKey: "custom-key",
        baseUrl: "https://llm.example.com/v1",
        apiShape: "anthropic",
      },
      fetchImpl,
    );
    const headers = new Headers(calls[1]!.init?.headers);
    expect(calls[1]!.url).toBe("https://llm.example.com/v1/models");
    expect(headers.get("x-api-key")).toBe("custom-key");
    expect(headers.get("anthropic-version")).toBe("2023-06-01");

    await expect(
      fetchProviderCatalog({ provider: "compatible", baseUrl: null }, fetchImpl),
    ).resolves.toEqual([]);
  });

  it("returns an empty catalog for providers without a list and on failures", async () => {
    await expect(fetchProviderCatalog({ provider: "openai" })).resolves.toEqual([]);
    const failing = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    await expect(
      fetchProviderCatalog({ provider: "compatible", baseUrl: "https://x.example/v1" }, failing),
    ).resolves.toEqual([]);
  });
});
