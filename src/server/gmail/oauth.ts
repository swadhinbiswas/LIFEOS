import { z } from "zod";

import { env, gmailConfigured } from "@/env";
import { signState } from "@/server/autopilot/state";

import { GMAIL_SCOPES } from "./client";

/**
 * Gmail OAuth 2.0 (ADR-148). The app origin is the existing deployment URL; a dedicated redirect
 * URI may override the default callback. Tokens are exchanged server-side and never returned to
 * the browser.
 */

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile";

const tokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive().optional(),
  scope: z.string().optional(),
  token_type: z.string().optional(),
});

export interface GmailTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  scopes: string[];
}

const appOrigin = (): string =>
  env.NEXT_PUBLIC_APP_URL ?? env.BETTER_AUTH_URL ?? "http://localhost:3000";

export function gmailOAuthReady(): boolean {
  return gmailConfigured;
}

export function gmailRedirectUri(): string {
  return env.GMAIL_REDIRECT_URI ?? `${appOrigin()}/api/integrations/gmail/callback`;
}

export function buildGmailAuthUrl(userId: string): string | null {
  if (!gmailConfigured || !env.GMAIL_CLIENT_ID) return null;
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", env.GMAIL_CLIENT_ID);
  url.searchParams.set("redirect_uri", gmailRedirectUri());
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GMAIL_SCOPES.join(" "));
  url.searchParams.set("access_type", "offline");
  // Consent ensures a refresh token is returned on reconnect as well as first connect.
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "false");
  url.searchParams.set("state", signState({ userId, provider: "gmail" }));
  return url.toString();
}

async function postToken(body: URLSearchParams): Promise<GmailTokens> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`gmail token exchange failed with status ${response.status}`);
  }
  const parsed = tokenResponse.parse(await response.json());
  return {
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token ?? null,
    expiresAt: parsed.expires_in ? new Date(Date.now() + parsed.expires_in * 1000) : null,
    scopes: (parsed.scope ?? GMAIL_SCOPES.join(" ")).split(/\s+/u).filter(Boolean),
  };
}

export async function exchangeGmailCode(code: string): Promise<GmailTokens> {
  if (!env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET) {
    throw new Error("Gmail OAuth is not configured");
  }
  // Never request more than the two minimum scopes, even if Google would grant more.
  return postToken(
    new URLSearchParams({
      code,
      client_id: env.GMAIL_CLIENT_ID,
      client_secret: env.GMAIL_CLIENT_SECRET,
      redirect_uri: gmailRedirectUri(),
      grant_type: "authorization_code",
    }),
  );
}

export async function refreshGmailToken(refreshToken: string): Promise<GmailTokens> {
  if (!env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET) {
    throw new Error("Gmail OAuth is not configured");
  }
  const tokens = await postToken(
    new URLSearchParams({
      refresh_token: refreshToken,
      client_id: env.GMAIL_CLIENT_ID,
      client_secret: env.GMAIL_CLIENT_SECRET,
      grant_type: "refresh_token",
    }),
  );
  return { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken };
}

export async function fetchGmailProfile(accessToken: string): Promise<{ email: string }> {
  const response = await fetch(PROFILE_URL, {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`gmail profile request failed with status ${response.status}`);
  const parsed = z.object({ emailAddress: z.string().email() }).parse(await response.json());
  return { email: parsed.emailAddress };
}
