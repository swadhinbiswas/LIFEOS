/**
 * Official social publishing transports (ADR-150): X API v2 and LinkedIn Posts API only.
 * No scraping, no unofficial endpoints. All failures surface a status/generic error — never a
 * token.
 */

import { env } from "@/env";

export const SOCIAL_PROVIDERS = ["x", "linkedin"] as const;
export type SocialProvider = (typeof SOCIAL_PROVIDERS)[number];

export const SOCIAL_SCOPES: Record<SocialProvider, readonly string[]> = {
  x: ["tweet.read", "tweet.write", "users.read", "offline.access"],
  linkedin: ["openid", "profile", "w_member_social"],
};

export const SOCIAL_LIMITS: Record<SocialProvider, number> = {
  x: 280,
  linkedin: 3_000,
};

export function isSocialProvider(value: string): value is SocialProvider {
  return (SOCIAL_PROVIDERS as readonly string[]).includes(value);
}

export interface SocialPublishInput {
  provider: SocialProvider;
  accessToken: string;
  externalId: string;
  text: string;
}

export interface SocialDeleteInput {
  provider: SocialProvider;
  accessToken: string;
  externalPostId: string;
}

export interface SocialTransport {
  publish(input: SocialPublishInput): Promise<{ externalPostId: string }>;
  delete(input: SocialDeleteInput): Promise<void>;
}

const TIMEOUT_MS = 15_000;
/** LinkedIn monthly API versions are supported for at least a year; keep this current (ADR-159). */
export const DEFAULT_LINKEDIN_API_VERSION = "202611";

export function linkedinApiVersion(): string {
  return env.LINKEDIN_API_VERSION ?? DEFAULT_LINKEDIN_API_VERSION;
}

async function publishX(input: SocialPublishInput): Promise<{ externalPostId: string }> {
  const response = await fetch("https://api.x.com/2/tweets", {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.accessToken}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ text: input.text }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`x publish failed with status ${response.status}`);
  const parsed = (await response.json()) as { data?: { id?: string } };
  if (!parsed.data?.id) throw new Error("x publish response had no tweet id");
  return { externalPostId: parsed.data.id };
}

async function deleteX(input: SocialDeleteInput): Promise<void> {
  const response = await fetch(
    `https://api.x.com/2/tweets/${encodeURIComponent(input.externalPostId)}`,
    {
      method: "DELETE",
      headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  if (!response.ok) throw new Error(`x delete failed with status ${response.status}`);
}

async function publishLinkedIn(input: SocialPublishInput): Promise<{ externalPostId: string }> {
  const response = await fetch("https://api.linkedin.com/rest/posts", {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.accessToken}`,
      "content-type": "application/json",
      "LinkedIn-Version": linkedinApiVersion(),
      "X-Restli-Protocol-Version": "2.0.0",
    },
    body: JSON.stringify({
      author: `urn:li:person:${input.externalId}`,
      commentary: input.text,
      visibility: "PUBLIC",
      distribution: {
        feedDistribution: "MAIN_FEED",
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`linkedin publish failed with status ${response.status}`);
  const headerId = response.headers.get("x-restli-id");
  if (headerId) return { externalPostId: headerId };
  const parsed = (await response.json().catch(() => ({}))) as { id?: string };
  if (!parsed.id) throw new Error("linkedin publish response had no post id");
  return { externalPostId: parsed.id };
}

async function deleteLinkedIn(input: SocialDeleteInput): Promise<void> {
  const response = await fetch(
    `https://api.linkedin.com/rest/posts/${encodeURIComponent(input.externalPostId)}`,
    {
      method: "DELETE",
      headers: {
        authorization: `Bearer ${input.accessToken}`,
        "LinkedIn-Version": linkedinApiVersion(),
        "X-Restli-Protocol-Version": "2.0.0",
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  if (!response.ok) throw new Error(`linkedin delete failed with status ${response.status}`);
}

/** Official provider clients; tests swap this with a fake transport. */
export function createSocialTransport(): SocialTransport {
  return {
    async publish(input) {
      return input.provider === "x" ? publishX(input) : publishLinkedIn(input);
    },
    async delete(input) {
      if (input.provider === "x") await deleteX(input);
      else await deleteLinkedIn(input);
    },
  };
}
