import { and, desc, eq } from "drizzle-orm";

import { newId } from "@/lib/id";
import { decryptSecret, encryptSecret } from "@/server/ai/crypto";
import { db } from "@/server/db";
import { social_accounts } from "@/server/db/schema";

import { refreshSocialToken, type SocialTokens } from "./oauth";
import type { SocialProvider } from "./providers";

/**
 * Social account storage (ADR-150). OAuth tokens are AES-256-GCM encrypted and never returned in
 * views; provider errors surface as a generic status, never a token.
 */

export type SocialAccountRow = typeof social_accounts.$inferSelect;

export interface SocialAccountView {
  id: string;
  provider: SocialProvider;
  handle: string;
  active: boolean;
  scopes: string[];
  connectedAt: string;
  expiresAt: string | null;
}

export function toSocialAccountView(row: SocialAccountRow): SocialAccountView {
  return {
    id: row.id,
    provider: row.provider === "linkedin" ? "linkedin" : "x",
    handle: row.handle,
    active: row.active,
    scopes: row.scopes.split(/\s+/u).filter(Boolean),
    connectedAt: row.created_at.toISOString(),
    expiresAt: row.token_expires_at ? new Date(row.token_expires_at).toISOString() : null,
  };
}

export async function saveSocialAccount(
  userId: string,
  input: {
    provider: SocialProvider;
    externalId: string;
    handle: string;
    accessToken: string;
    refreshToken?: string | null;
    expiresAt?: Date | null;
    scopes?: string[];
  },
): Promise<SocialAccountView> {
  const values = {
    handle: input.handle,
    access_token_encrypted: encryptSecret(input.accessToken),
    refresh_token_encrypted: input.refreshToken ? encryptSecret(input.refreshToken) : null,
    token_expires_at: input.expiresAt ?? null,
    scopes: (input.scopes ?? []).join(" "),
    active: true,
    updated_at: new Date(),
  };
  const [existing] = await db
    .select()
    .from(social_accounts)
    .where(
      and(
        eq(social_accounts.user_id, userId),
        eq(social_accounts.provider, input.provider),
        eq(social_accounts.external_id, input.externalId),
      ),
    )
    .limit(1);
  if (existing) {
    const [updated] = await db
      .update(social_accounts)
      .set(values)
      .where(and(eq(social_accounts.id, existing.id), eq(social_accounts.user_id, userId)))
      .returning();
    if (!updated) throw new Error("social account update returned no row");
    return toSocialAccountView(updated);
  }
  const [row] = await db
    .insert(social_accounts)
    .values({
      id: newId(),
      user_id: userId,
      provider: input.provider,
      external_id: input.externalId,
      ...values,
    })
    .returning();
  if (!row) throw new Error("social account insert returned no row");
  return toSocialAccountView(row);
}

export async function listSocialAccounts(userId: string): Promise<SocialAccountView[]> {
  const rows = await db
    .select()
    .from(social_accounts)
    .where(eq(social_accounts.user_id, userId))
    .orderBy(desc(social_accounts.created_at));
  return rows.map(toSocialAccountView);
}

export async function listActiveSocialAccounts(userId: string): Promise<SocialAccountView[]> {
  return (await listSocialAccounts(userId)).filter((account) => account.active);
}

export async function getSocialAccountRow(
  userId: string,
  accountId: string,
): Promise<SocialAccountRow | null> {
  const [row] = await db
    .select()
    .from(social_accounts)
    .where(and(eq(social_accounts.id, accountId), eq(social_accounts.user_id, userId)))
    .limit(1);
  return row ?? null;
}

export async function disconnectSocialAccount(userId: string, accountId: string): Promise<void> {
  await db
    .delete(social_accounts)
    .where(and(eq(social_accounts.id, accountId), eq(social_accounts.user_id, userId)));
}

export type SocialAuthResult =
  | { ok: true; accessToken: string; provider: SocialProvider }
  | { ok: false; reason: "not_found" | "inactive" | "needs_reconnect" };

export async function getSocialAccountToken(
  userId: string,
  accountId: string,
  now: Date = new Date(),
  options: { refresh?: (provider: SocialProvider, token: string) => Promise<SocialTokens> } = {},
): Promise<SocialAuthResult> {
  const row = await getSocialAccountRow(userId, accountId);
  if (!row) return { ok: false, reason: "not_found" };
  if (!row.active) return { ok: false, reason: "inactive" };
  const provider: SocialProvider = row.provider === "linkedin" ? "linkedin" : "x";

  let accessToken: string;
  try {
    accessToken = decryptSecret(row.access_token_encrypted);
  } catch {
    await db
      .update(social_accounts)
      .set({ active: false, updated_at: new Date() })
      .where(and(eq(social_accounts.id, row.id), eq(social_accounts.user_id, userId)));
    return { ok: false, reason: "needs_reconnect" };
  }

  const expires = row.token_expires_at ? new Date(row.token_expires_at).getTime() : null;
  if (expires === null || expires > now.getTime() + 60_000) {
    return { ok: true, accessToken, provider };
  }
  if (!row.refresh_token_encrypted) {
    await db
      .update(social_accounts)
      .set({ active: false, updated_at: new Date() })
      .where(and(eq(social_accounts.id, row.id), eq(social_accounts.user_id, userId)));
    return { ok: false, reason: "needs_reconnect" };
  }

  try {
    const refreshToken = decryptSecret(row.refresh_token_encrypted);
    const refreshFn = options.refresh ?? refreshSocialToken;
    const tokens = await refreshFn(provider, refreshToken);
    await saveSocialAccount(userId, {
      provider,
      externalId: row.external_id,
      handle: row.handle,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? refreshToken,
      expiresAt: tokens.expiresAt,
      scopes: tokens.scopes,
    });
    return { ok: true, accessToken: tokens.accessToken, provider };
  } catch {
    await db
      .update(social_accounts)
      .set({ active: false, updated_at: new Date() })
      .where(and(eq(social_accounts.id, row.id), eq(social_accounts.user_id, userId)));
    return { ok: false, reason: "needs_reconnect" };
  }
}
