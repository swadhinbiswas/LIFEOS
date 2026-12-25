import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { env } from "@/env";

/**
 * Signed OAuth state (ADR-148/150). The callback is a top-level redirect that carries the user
 * id and provider inside an HMAC-signed, expiring token, so a forged callback cannot attach an
 * attacker's mailbox/social account to another user.
 */

export interface OAuthStatePayload {
  userId: string;
  provider: string;
  nonce: string;
  exp: number;
  /** Optional encrypted metadata (e.g. a PKCE verifier ciphertext), opaque to the browser. */
  data?: Record<string, string>;
}

const key = (): string => env.BETTER_AUTH_SECRET;

const sign = (body: string): string => createHmac("sha256", key()).update(body).digest("base64url");

export function signState(
  input: { userId: string; provider: string; data?: Record<string, string> },
  now = new Date(),
): string {
  const payload: OAuthStatePayload = {
    userId: input.userId,
    provider: input.provider,
    nonce: randomBytes(12).toString("base64url"),
    exp: now.getTime() + 10 * 60 * 1000,
    ...(input.data ? { data: input.data } : {}),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function verifyState(
  token: string | null | undefined,
  provider: string,
  now = new Date(),
): OAuthStatePayload | null {
  if (!token) return null;
  const [body, signature] = token.split(".");
  if (!body || !signature) return null;
  const expected = Buffer.from(sign(body));
  const received = Buffer.from(signature);
  if (expected.length !== received.length) return null;
  if (!timingSafeEqual(expected, received)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as OAuthStatePayload;
    if (parsed.provider !== provider) return null;
    if (typeof parsed.userId !== "string" || typeof parsed.exp !== "number") return null;
    if (parsed.exp <= now.getTime()) return null;
    return parsed;
  } catch {
    return null;
  }
}
