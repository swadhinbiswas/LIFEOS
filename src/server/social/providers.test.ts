/** @vitest-environment node */
import { rmSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

const DB_FILE = `.data/social-providers-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "test-secret-0123456789abcdef";
process.env.LINKEDIN_API_VERSION = "202611";
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { createSocialTransport, linkedinApiVersion } = await import("./providers");

afterEach(() => vi.restoreAllMocks());

describe("official social provider wire requests (ADR-150/159)", () => {
  it("publishes and deletes on X API v2 with bearer auth and status-only errors", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calls.push({ url: String(input), init: init as RequestInit });
      const url = String(input);
      if (url.endsWith("/tweets") && init?.method === "POST") {
        return new Response(JSON.stringify({ data: { id: "tweet-99" } }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(null, { status: 204 });
    });
    const transport = createSocialTransport();

    await expect(
      transport.publish({
        provider: "x",
        accessToken: "x-token",
        externalId: "x-user",
        text: "hello x",
      }),
    ).resolves.toEqual({ externalPostId: "tweet-99" });
    expect(calls[0]!.url).toBe("https://api.x.com/2/tweets");
    expect(calls[0]!.init?.method).toBe("POST");
    expect(new Headers(calls[0]!.init?.headers).get("authorization")).toBe("Bearer x-token");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ text: "hello x" });

    await transport.delete({ provider: "x", accessToken: "x-token", externalPostId: "tweet-99" });
    expect(calls[1]!.url).toBe("https://api.x.com/2/tweets/tweet-99");
    expect(calls[1]!.init?.method).toBe("DELETE");

    fetchSpy.mockResolvedValueOnce(new Response("nope", { status: 401 }));
    await expect(
      transport.publish({
        provider: "x",
        accessToken: "x-secret-token",
        externalId: "x-user",
        text: "fail",
      }),
    ).rejects.toThrow("x publish failed with status 401");
  });

  it("publishes and deletes on LinkedIn Posts API with version + restli headers", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calls.push({ url: String(input), init: init as RequestInit });
      const url = String(input);
      if (url.endsWith("/rest/posts") && init?.method === "POST") {
        return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:42" } });
      }
      return new Response(null, { status: 204 });
    });
    expect(linkedinApiVersion()).toBe("202611");
    const transport = createSocialTransport();

    await expect(
      transport.publish({
        provider: "linkedin",
        accessToken: "li-token",
        externalId: "li-user",
        text: "hello linkedin",
      }),
    ).resolves.toEqual({ externalPostId: "urn:li:share:42" });
    expect(calls[0]!.url).toBe("https://api.linkedin.com/rest/posts");
    const headers = new Headers(calls[0]!.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer li-token");
    expect(headers.get("linkedin-version")).toBe("202611");
    expect(headers.get("x-restli-protocol-version")).toBe("2.0.0");
    expect(JSON.parse(String(calls[0]!.init?.body))).toMatchObject({
      author: "urn:li:person:li-user",
      commentary: "hello linkedin",
      visibility: "PUBLIC",
      lifecycleState: "PUBLISHED",
      distribution: { feedDistribution: "MAIN_FEED" },
    });

    await transport.delete({
      provider: "linkedin",
      accessToken: "li-token",
      externalPostId: "urn:li:share:42",
    });
    expect(calls[1]!.url).toBe("https://api.linkedin.com/rest/posts/urn%3Ali%3Ashare%3A42");
    expect(calls[1]!.init?.method).toBe("DELETE");
    expect(new Headers(calls[1]!.init?.headers).get("linkedin-version")).toBe("202611");
  });
});
