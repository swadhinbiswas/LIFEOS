import { createHash, randomBytes } from "node:crypto";

import { z } from "zod";

import { env, linkedinConfigured, xConfigured } from "@/env";
import { decryptSecret, encryptSecret } from "@/server/ai/crypto";
import { signState, type OAuthStatePayload } from "@/server/autopilot/state";

import { SOCIAL_SCOPES, type SocialProvider } from "./providers";

/**
 * OAuth 2.0 for X and LinkedIn (ADR-150). X uses PKCE: the verifier is encrypted and carried in
 * the signed state token, so no extra table is needed and the browser cannot read the verifier.
 * Tokens are stored encrypted by the accounts service.
 */

const TIMEOUT_MS = 15_000;

const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive().optional(),
  scope: z.string().optional(),
});

export interface SocialTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  scopes: string[];
}

export interface SocialIdentity {
  externalId: string;
  handle: string;
  tokens: SocialTokens;
}

const appOrigin = (): string =>
  env.NEXT_PUBLIC_APP_URL ?? env.BETTER_AUTH_URL ?? "http://localhost:3000";

export function socialProviderConfigured(provider: SocialProvider): boolean {
  return provider === "x" ? xConfigured : linkedinConfigured;
}

export function socialRedirectUri(provider: SocialProvider): string {
  if (provider === "x") {
    return env.X_REDIRECT_URI ?? `${appOrigin()}/api/integrations/social/x/callback`;
  }
  return env.LINKEDIN_REDIRECT_URI ?? `${appOrigin()}/api/integrations/social/linkedin/callback`;
}

function parseTokens(raw: unknown, fallbackScopes: readonly string[]): SocialTokens {
  const parsed = tokenSchema.parse(raw);
  return {
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token ?? null,
    expiresAt: parsed.expires_in ? new Date(Date.now() + parsed.expires_in * 1000) : null,
    scopes: (parsed.scope ?? fallbackScopes.join(" ")).split(/\s+/u).filter(Boolean),
  };
}

export function buildSocialAuthUrl(provider: SocialProvider, userId: string): string | null {
  if (!socialProviderConfigured(provider)) return null;
  if (provider === "x") {
    if (!env.X_CLIENT_ID) return null;
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = signState({
      userId,
      provider: "x",
      data: { verifier: encryptSecret(verifier) },
    });
    const url = new URL("https://twitter.com/i/oauth2/authorize");
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", env.X_CLIENT_ID);
    url.searchParams.set("redirect_uri", socialRedirectUri("x"));
    url.searchParams.set("scope", SOCIAL_SCOPES.x.join(" "));
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  }

  if (!env.LINKEDIN_CLIENT_ID) return null;
  const state = signState({ userId, provider: "linkedin" });
  const url = new URL("https://www.linkedin.com/oauth/v2/authorization");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", env.LINKEDIN_CLIENT_ID);
  url.searchParams.set("redirect_uri", socialRedirectUri("linkedin"));
  url.searchParams.set("scope", SOCIAL_SCOPES.linkedin.join(" "));
  url.searchParams.set("state", state);
  return url.toString();
}

async function fetchJson<T>(url: string, init: RequestInit, label: string): Promise<T> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${label} failed with status ${response.status}`);
  return (await response.json()) as T;
}

async function exchangeX(code: string, state: OAuthStatePayload): Promise<SocialIdentity> {
  if (!env.X_CLIENT_ID || !env.X_CLIENT_SECRET) throw new Error("X OAuth is not configured");
  const encryptedVerifier = state.data?.verifier;
  if (!encryptedVerifier) throw new Error("missing PKCE verifier");
  const verifier = decryptSecret(encryptedVerifier);
  const basic = Buffer.from(`${env.X_CLIENT_ID}:${env.X_CLIENT_SECRET}`).toString("base64");
  const raw = await fetchJson<unknown>(
    "https://api.x.com/2/oauth2/token",
    {
      method: "POST",
      headers: {
        authorization: `Basic ${basic}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: socialRedirectUri("x"),
        code_verifier: verifier,
      }),
    },
    "x token exchange",
  );
  const tokens = parseTokens(raw, SOCIAL_SCOPES.x);
  const profile = await fetchJson<{ data?: { id?: string; username?: string } }>(
    "https://api.x.com/2/users/me",
    { headers: { authorization: `Bearer ${tokens.accessToken}` } },
    "x profile",
  );
  const externalId = profile.data?.id;
  if (!externalId) throw new Error("x profile had no id");
  return {
    externalId,
    handle: profile.data?.username ? `@${profile.data.username}` : externalId,
    tokens,
  };
}

async function exchangeLinkedIn(code: string): Promise<SocialIdentity> {
  if (!env.LINKEDIN_CLIENT_ID || !env.LINKEDIN_CLIENT_SECRET) {
    throw new Error("LinkedIn OAuth is not configured");
  }
  const raw = await fetchJson<unknown>(
    "https://www.linkedin.com/oauth/v2/accessToken",
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: socialRedirectUri("linkedin"),
        client_id: env.LINKEDIN_CLIENT_ID,
        client_secret: env.LINKEDIN_CLIENT_SECRET,
      }),
    },
    "linkedin token exchange",
  );
  const tokens = parseTokens(raw, SOCIAL_SCOPES.linkedin);
  const profile = await fetchJson<{ sub?: string; name?: string; email?: string }>(
    "https://api.linkedin.com/v2/userinfo",
    { headers: { authorization: `Bearer ${tokens.accessToken}` } },
    "linkedin profile",
  );
  if (!profile.sub) throw new Error("linkedin profile had no subject");
  return {
    externalId: profile.sub,
    handle: profile.name ?? profile.email ?? profile.sub,
    tokens,
  };
}

export async function exchangeSocialCode(
  provider: SocialProvider,
  code: string,
  state: OAuthStatePayload,
): Promise<SocialIdentity> {
  return provider === "x" ? exchangeX(code, state) : exchangeLinkedIn(code);
}

export async function refreshSocialToken(
  provider: SocialProvider,
  refreshToken: string,
): Promise<SocialTokens> {
  if (provider === "x") {
    if (!env.X_CLIENT_ID || !env.X_CLIENT_SECRET) throw new Error("X OAuth is not configured");
    const basic = Buffer.from(`${env.X_CLIENT_ID}:${env.X_CLIENT_SECRET}`).toString("base64");
    const raw = await fetchJson<unknown>(
      "https://api.x.com/2/oauth2/token",
      {
        method: "POST",
        headers: {
          authorization: `Basic ${basic}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
      },
      "x token refresh",
    );
    return parseTokens(raw, SOCIAL_SCOPES.x);
  }
  if (!env.LINKEDIN_CLIENT_ID || !env.LINKEDIN_CLIENT_SECRET) {
    throw new Error("LinkedIn OAuth is not configured");
  }
  const raw = await fetchJson<unknown>(
    "https://www.linkedin.com/oauth/v2/accessToken",
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: env.LINKEDIN_CLIENT_ID,
        client_secret: env.LINKEDIN_CLIENT_SECRET,
      }),
    },
    "linkedin token refresh",
  );
  return parseTokens(raw, SOCIAL_SCOPES.linkedin);
}
