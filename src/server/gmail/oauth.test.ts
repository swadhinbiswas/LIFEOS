/** @vitest-environment node */
import { rmSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

// Configure a fake OAuth app before importing env-dependent modules. The unique DB file is not
// used by these token/URL tests but keeps env validation isolated like other integration tests.
const DB_FILE = `.data/gmail-oauth-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "test-secret-0123456789abcdef";
process.env.GMAIL_CLIENT_ID = "test-gmail-client-id";
process.env.GMAIL_CLIENT_SECRET = "test-gmail-client-secret";
process.env.NEXT_PUBLIC_APP_URL = "https://lifeos.example.test";
process.env.BETTER_AUTH_URL = "https://lifeos.example.test";
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { verifyState } = await import("@/server/autopilot/state");
const { GMAIL_LABEL_SCOPES, GMAIL_MODIFY_SCOPE, GMAIL_SCOPES, hasGmailLabelWriteBack } =
  await import("./client");
const { buildGmailAuthUrl, exchangeGmailCode, refreshGmailToken } = await import("./oauth");

const tokenResponse = (body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

describe("Gmail OAuth scopes and label write-back consent (ADR-157)", () => {
  it("keeps default scopes minimal and adds gmail.modify only in the explicit labels flow", () => {
    expect(GMAIL_SCOPES).toEqual([
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.compose",
    ]);
    expect(GMAIL_MODIFY_SCOPE).toBe("https://www.googleapis.com/auth/gmail.modify");
    expect(GMAIL_LABEL_SCOPES).toEqual([...GMAIL_SCOPES, GMAIL_MODIFY_SCOPE]);
    expect((GMAIL_SCOPES as readonly string[]).includes(GMAIL_MODIFY_SCOPE)).toBe(false);
    expect(hasGmailLabelWriteBack([...GMAIL_SCOPES])).toBe(false);
    expect(hasGmailLabelWriteBack([...GMAIL_LABEL_SCOPES])).toBe(true);
  });

  it("builds a default consent URL without gmail.modify and an opt-in URL with it", () => {
    const minimal = buildGmailAuthUrl("user-1");
    expect(minimal).toBeTruthy();
    const minimalUrl = new URL(minimal!);
    expect(minimalUrl.searchParams.get("scope")).toBe(GMAIL_SCOPES.join(" "));
    expect(minimalUrl.searchParams.get("scope")).not.toContain("gmail.modify");
    const minimalState = verifyState(minimalUrl.searchParams.get("state"), "gmail");
    expect(minimalState?.userId).toBe("user-1");
    expect(minimalState?.data).toBeUndefined();

    const labels = buildGmailAuthUrl("user-1", { labelWriteBack: true });
    const labelsUrl = new URL(labels!);
    expect(labelsUrl.searchParams.get("scope")).toBe(GMAIL_LABEL_SCOPES.join(" "));
    expect(labelsUrl.searchParams.get("scope")).toContain("gmail.modify");
    const state = verifyState(labelsUrl.searchParams.get("state"), "gmail");
    expect(state?.data).toEqual({ scopeMode: "labels" });
  });

  it("uses the requested scope set only as token-response fallback and keeps actual grants", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      fetchSpy.mockResolvedValueOnce(
        tokenResponse({ access_token: "a1", refresh_token: "r1", expires_in: 3600 }),
      );
      const withLabels = await exchangeGmailCode("code-1", { labelWriteBack: true });
      expect(withLabels.scopes).toEqual([...GMAIL_LABEL_SCOPES]);

      fetchSpy.mockResolvedValueOnce(
        tokenResponse({ access_token: "a2", refresh_token: "r2", expires_in: 3600 }),
      );
      const minimal = await exchangeGmailCode("code-2");
      expect(minimal.scopes).toEqual([...GMAIL_SCOPES]);

      // Granular consent: the user unticked the broader scope; store what Google actually granted.
      fetchSpy.mockResolvedValueOnce(
        tokenResponse({
          access_token: "a3",
          refresh_token: "r3",
          expires_in: 3600,
          scope: GMAIL_SCOPES.join(" "),
        }),
      );
      const narrowed = await exchangeGmailCode("code-3", { labelWriteBack: true });
      expect(narrowed.scopes).toEqual([...GMAIL_SCOPES]);

      // Refresh responses commonly omit scope; return [] so the connection merges stored scopes.
      fetchSpy.mockResolvedValueOnce(tokenResponse({ access_token: "a4", expires_in: 3600 }));
      const refreshed = await refreshGmailToken("r4");
      expect(refreshed.scopes).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
