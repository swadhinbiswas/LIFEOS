import { eq } from "drizzle-orm";

import { newId } from "@/lib/id";
import { decryptSecret, encryptSecret, isEncryptionConfigured } from "@/server/ai/crypto";
import { db } from "@/server/db";
import { gmail_connections } from "@/server/db/schema";

import { hasGmailLabelWriteBack } from "./client";
import { gmailOAuthReady, refreshGmailToken, type GmailTokens } from "./oauth";

/**
 * Gmail connection storage (ADR-148). Tokens are AES-256-GCM encrypted with the ADR-074 helper;
 * the read view never includes tokens or ciphertext. OAuth is hidden until configured, while
 * injected transports keep the service testable without real Google credentials.
 */

export interface GmailConnectionView {
  connected: boolean;
  configured: boolean;
  email: string | null;
  status: "connected" | "needs_reconnect" | null;
  scopes: string[];
  /** True only when the connection explicitly granted `gmail.modify` (ADR-157). */
  labelWriteBack: boolean;
  connectedAt: string | null;
}

export async function saveGmailConnection(
  userId: string,
  input: {
    email: string;
    accessToken: string;
    refreshToken?: string | null;
    expiresAt?: Date | null;
    scopes?: string[];
  },
): Promise<void> {
  if (!isEncryptionConfigured()) {
    throw new Error("AI encryption is not configured; cannot store Gmail tokens");
  }
  const values = {
    email: input.email,
    access_token_encrypted: encryptSecret(input.accessToken),
    refresh_token_encrypted: input.refreshToken ? encryptSecret(input.refreshToken) : null,
    token_expires_at: input.expiresAt ?? null,
    scopes: (input.scopes ?? []).join(" "),
    status: "connected",
    updated_at: new Date(),
  };
  const [existing] = await db
    .select({ id: gmail_connections.id })
    .from(gmail_connections)
    .where(eq(gmail_connections.user_id, userId))
    .limit(1);
  if (existing) {
    await db.update(gmail_connections).set(values).where(eq(gmail_connections.id, existing.id));
  } else {
    await db.insert(gmail_connections).values({
      id: newId(),
      user_id: userId,
      ...values,
    });
  }
}

export async function disconnectGmail(userId: string): Promise<void> {
  await db.delete(gmail_connections).where(eq(gmail_connections.user_id, userId));
}

export async function getGmailConnectionView(userId: string): Promise<GmailConnectionView> {
  const [row] = await db
    .select()
    .from(gmail_connections)
    .where(eq(gmail_connections.user_id, userId))
    .limit(1);
  const scopes = row ? row.scopes.split(/\s+/u).filter(Boolean) : [];
  return {
    connected: Boolean(row),
    configured: gmailOAuthReady(),
    email: row?.email ?? null,
    status: row ? (row.status === "needs_reconnect" ? "needs_reconnect" : "connected") : null,
    scopes,
    labelWriteBack: hasGmailLabelWriteBack(scopes),
    connectedAt: row ? row.created_at.toISOString() : null,
  };
}

export type GmailAuthResult =
  { ok: true; accessToken: string } | { ok: false; reason: "not_connected" | "needs_reconnect" };

export async function markGmailNeedsReconnect(userId: string): Promise<void> {
  await db
    .update(gmail_connections)
    .set({ status: "needs_reconnect", updated_at: new Date() })
    .where(eq(gmail_connections.user_id, userId));
}

/**
 * Resolve a usable access token, refreshing it when it is about to expire. A failed refresh marks
 * the connection `needs_reconnect` rather than throwing loop errors forever.
 */
export async function getGmailAccessToken(
  userId: string,
  now: Date = new Date(),
  options: { refresh?: (refreshToken: string) => Promise<GmailTokens> } = {},
): Promise<GmailAuthResult> {
  const [row] = await db
    .select()
    .from(gmail_connections)
    .where(eq(gmail_connections.user_id, userId))
    .limit(1);
  if (!row) return { ok: false, reason: "not_connected" };
  if (row.status === "needs_reconnect") return { ok: false, reason: "needs_reconnect" };

  let accessToken: string;
  try {
    accessToken = decryptSecret(row.access_token_encrypted);
  } catch {
    await markGmailNeedsReconnect(userId);
    return { ok: false, reason: "needs_reconnect" };
  }

  const expiresMs = row.token_expires_at ? new Date(row.token_expires_at).getTime() : null;
  if (expiresMs === null || expiresMs > now.getTime() + 60_000) {
    return { ok: true, accessToken };
  }
  if (!row.refresh_token_encrypted) {
    await markGmailNeedsReconnect(userId);
    return { ok: false, reason: "needs_reconnect" };
  }

  try {
    const refreshToken = decryptSecret(row.refresh_token_encrypted);
    const refreshFn = options.refresh ?? refreshGmailToken;
    const tokens = await refreshFn(refreshToken);
    const existingScopes = row.scopes.split(/\s+/u).filter(Boolean);
    await saveGmailConnection(userId, {
      email: row.email,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? refreshToken,
      expiresAt: tokens.expiresAt,
      // A refresh response often omits `scope`; keep the stored granted scopes so an opted-in
      // `gmail.modify` connection does not silently lose label write-back (ADR-157).
      scopes: tokens.scopes.length > 0 ? tokens.scopes : existingScopes,
    });
    return { ok: true, accessToken: tokens.accessToken };
  } catch {
    await markGmailNeedsReconnect(userId);
    return { ok: false, reason: "needs_reconnect" };
  }
}
