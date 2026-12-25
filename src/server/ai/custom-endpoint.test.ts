/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import type { Resolver } from "@/server/webhooks/ssrf";

import {
  normalizeProviderBaseUrl,
  safeProviderBaseUrl,
  validateProviderBaseUrl,
} from "./custom-endpoint";

const resolvesTo =
  (...addresses: string[]): Resolver =>
  async () =>
    addresses.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }));

describe("custom provider base URL guard (ADR-155)", () => {
  it("normalizes trailing slashes and whitespace", () => {
    expect(normalizeProviderBaseUrl("  https://llm.example.com/v1///  ")).toBe(
      "https://llm.example.com/v1",
    );
  });

  it("rejects empty, non-http, credentialed and query/fragment URLs in shape validation", async () => {
    const never = async (): Promise<never> => {
      throw new Error("should not resolve");
    };
    for (const bad of ["", "   ", "not a url", "ftp://llm.example.com/v1"]) {
      await expect(validateProviderBaseUrl(bad, { resolver: never })).rejects.toThrow();
    }
    await expect(
      validateProviderBaseUrl("https://user:pass@llm.example.com/v1", { resolver: never }),
    ).rejects.toThrow(/credentials/u);
    await expect(
      validateProviderBaseUrl("https://llm.example.com/v1?key=x", { resolver: never }),
    ).rejects.toThrow(/query/u);
    await expect(
      validateProviderBaseUrl("https://llm.example.com/v1#frag", { resolver: never }),
    ).rejects.toThrow(/fragment/u);
  });

  it("blocks loopback, private and metadata addresses unless explicitly allowed", async () => {
    const never = async (): Promise<never> => {
      throw new Error("should not resolve");
    };
    for (const blocked of [
      "http://localhost:11434/v1",
      "http://127.0.0.1:11434/v1",
      "http://10.0.0.5/v1",
      "http://169.254.169.254/latest",
    ]) {
      await expect(validateProviderBaseUrl(blocked, { resolver: never })).rejects.toThrow(
        /Provider base URLs/u,
      );
    }
    await expect(
      validateProviderBaseUrl("http://127.0.0.1:11434/v1", {
        allowPrivate: true,
        resolver: never,
      }),
    ).resolves.toBe("http://127.0.0.1:11434/v1");
  });

  it("rejects a hostname resolving to a private address and accepts a public one", async () => {
    await expect(
      validateProviderBaseUrl("https://internal.example.com/v1", {
        resolver: resolvesTo("10.0.0.5"),
      }),
    ).rejects.toThrow(/private address/u);
    await expect(
      validateProviderBaseUrl("https://llm.example.com/v1/", {
        resolver: resolvesTo("93.184.216.34"),
      }),
    ).resolves.toBe("https://llm.example.com/v1");
  });

  it("re-checks stored URLs synchronously without DNS and respects the operator flag", () => {
    expect(safeProviderBaseUrl("https://llm.example.com/v1/", false)).toBe(
      "https://llm.example.com/v1",
    );
    expect(safeProviderBaseUrl("http://127.0.0.1:11434/v1", false)).toBeNull();
    expect(safeProviderBaseUrl("http://127.0.0.1:11434/v1", true)).toBe(
      "http://127.0.0.1:11434/v1",
    );
    expect(safeProviderBaseUrl("https://user:pass@llm.example.com/v1", false)).toBeNull();
    expect(safeProviderBaseUrl(null, false)).toBeNull();
  });
});
