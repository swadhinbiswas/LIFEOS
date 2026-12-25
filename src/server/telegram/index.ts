import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { and, eq, gt, isNull } from "drizzle-orm";

import { telegramConfigured, env } from "@/env";
import { newId } from "@/lib/id";
import { db } from "@/server/db";
import { telegram_link_codes, telegram_links } from "@/server/db/schema";

/**
 * Telegram delivery and account linking (ADR-149).
 *
 * - Link: authenticated user gets a short-lived one-time code; the webhook verifies the secret
 *   header and accepts only `/start <code>` or `/stop`. Every other message is ignored as
 *   untrusted data — there is no command surface.
 * - Send: official Bot API when `TELEGRAM_BOT_TOKEN` + webhook secret are configured; otherwise a
 *   documented file outbox mock in `.data/telegram-outbox` so dev/tests/self-hosters still see
 *   generated messages. The bot token is never logged or written to the outbox.
 */

export const TELEGRAM_CODE_TTL_MS = 10 * 60 * 1000;
export const TELEGRAM_MESSAGE_LIMIT = 4_096;

const OUTBOX_DIR = join(process.cwd(), ".data", "telegram-outbox");

export interface TelegramLinkView {
  chatId: string;
  username: string | null;
  linkedAt: string;
}

export interface TelegramLinkCode {
  code: string;
  expiresAt: Date;
  deepLink: string | null;
}

export async function getTelegramLink(userId: string): Promise<TelegramLinkView | null> {
  const [row] = await db
    .select()
    .from(telegram_links)
    .where(eq(telegram_links.user_id, userId))
    .limit(1);
  if (!row) return null;
  return {
    chatId: row.chat_id,
    username: row.username,
    linkedAt: row.linked_at.toISOString(),
  };
}

export async function createTelegramLinkCode(
  userId: string,
  now: Date = new Date(),
): Promise<TelegramLinkCode> {
  const code = randomBytes(6).toString("hex").toUpperCase();
  const expiresAt = new Date(now.getTime() + TELEGRAM_CODE_TTL_MS);
  await db.insert(telegram_link_codes).values({
    code,
    user_id: userId,
    expires_at: expiresAt,
  });
  const username = env.TELEGRAM_BOT_USERNAME?.replace(/^@/u, "");
  return {
    code,
    expiresAt,
    deepLink: username ? `https://t.me/${username}?start=${code}` : null,
  };
}

export type ConsumeCodeResult =
  | { ok: true; userId: string }
  | { ok: false; reason: "unknown_or_expired" | "chat_already_linked" };

export async function consumeTelegramLinkCode(
  code: string,
  chatId: string,
  username: string | null,
  now: Date = new Date(),
): Promise<ConsumeCodeResult> {
  const normalized = code.trim().toUpperCase();
  const [row] = await db
    .select()
    .from(telegram_link_codes)
    .where(
      and(
        eq(telegram_link_codes.code, normalized),
        isNull(telegram_link_codes.used_at),
        gt(telegram_link_codes.expires_at, now),
      ),
    )
    .limit(1);
  if (!row) return { ok: false, reason: "unknown_or_expired" };

  const [other] = await db
    .select({ userId: telegram_links.user_id })
    .from(telegram_links)
    .where(eq(telegram_links.chat_id, chatId))
    .limit(1);
  if (other && other.userId !== row.user_id) {
    return { ok: false, reason: "chat_already_linked" };
  }

  // One link per user and per chat: re-linking replaces the previous chat for this user.
  await db.delete(telegram_links).where(eq(telegram_links.user_id, row.user_id));
  await db.delete(telegram_links).where(eq(telegram_links.chat_id, chatId));
  await db.insert(telegram_links).values({
    id: newId(),
    user_id: row.user_id,
    chat_id: chatId,
    username: username ?? null,
    linked_at: now,
  });
  await db
    .update(telegram_link_codes)
    .set({ used_at: now })
    .where(eq(telegram_link_codes.code, normalized));
  return { ok: true, userId: row.user_id };
}

export async function unlinkTelegramByChat(chatId: string): Promise<boolean> {
  const deleted = await db
    .delete(telegram_links)
    .where(eq(telegram_links.chat_id, chatId))
    .returning({ id: telegram_links.id });
  return deleted.length > 0;
}

export async function unlinkTelegram(userId: string): Promise<void> {
  await db.delete(telegram_links).where(eq(telegram_links.user_id, userId));
}

export interface TelegramSendResult {
  ok: boolean;
  mocked: boolean;
  error?: string;
}

/** Send a plain-text Telegram message. Never includes the bot token in logs or errors. */
export async function sendTelegramMessage(
  chatId: string,
  text: string,
  now: Date = new Date(),
): Promise<TelegramSendResult> {
  const body =
    text.length > TELEGRAM_MESSAGE_LIMIT ? `${text.slice(0, TELEGRAM_MESSAGE_LIMIT - 1)}…` : text;
  if (!telegramConfigured || !env.TELEGRAM_BOT_TOKEN) {
    mkdirSync(OUTBOX_DIR, { recursive: true });
    const file = join(OUTBOX_DIR, `${now.getTime()}-${randomBytes(3).toString("hex")}.json`);
    writeFileSync(file, JSON.stringify({ chatId, text: body, at: now.toISOString() }), "utf8");
    return { ok: true, mocked: true };
  }

  try {
    const response = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: body, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) {
      return { ok: false, mocked: false, error: `telegram api status ${response.status}` };
    }
    return { ok: true, mocked: false };
  } catch {
    // Do not surface the caught error: the request URL contains the bot token.
    return { ok: false, mocked: false, error: "telegram request failed" };
  }
}

export async function notifyUserTelegram(
  userId: string,
  text: string,
  now: Date = new Date(),
): Promise<TelegramSendResult & { skipped?: "not_linked" }> {
  const link = await getTelegramLink(userId);
  if (!link) return { ok: false, mocked: false, skipped: "not_linked" };
  return sendTelegramMessage(link.chatId, text, now);
}

/** Constant-time check of Telegram's webhook secret header. */
export function verifyTelegramWebhookSecret(headerValue: string | null): boolean {
  if (!telegramConfigured || !env.TELEGRAM_WEBHOOK_SECRET || !headerValue) return false;
  const expected = Buffer.from(env.TELEGRAM_WEBHOOK_SECRET);
  const received = Buffer.from(headerValue);
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

export interface TelegramUpdate {
  message?: {
    chat?: { id?: number | string };
    from?: { username?: string };
    text?: string;
  };
}

export interface TelegramUpdateResult {
  handled: boolean;
  action?: "linked" | "unlinked" | "invalid" | "ignored";
  userId?: string;
  reply?: string;
}

/** Handle one webhook update. Only `/start <code>` and `/stop` are recognised. */
export async function handleTelegramUpdate(
  update: unknown,
  now: Date = new Date(),
): Promise<TelegramUpdateResult> {
  const parsed = update as TelegramUpdate | null;
  const msg = parsed?.message;
  const chatIdRaw = msg?.chat?.id;
  if (chatIdRaw === undefined || chatIdRaw === null) return { handled: false, action: "ignored" };
  const chatId = String(chatIdRaw);
  const text = (msg?.text ?? "").trim();
  if (!text.startsWith("/")) return { handled: false, action: "ignored" };

  const [command, ...args] = text.split(/\s+/u);
  const name = (command ?? "").split("@")[0];
  if (name === "/stop") {
    const removed = await unlinkTelegramByChat(chatId);
    const reply = removed ? "LifeOS autopilot unlinked." : "This chat was not linked.";
    await sendTelegramMessage(chatId, reply, now);
    return { handled: true, action: "unlinked", reply };
  }
  if (name === "/start") {
    const code = args[0] ?? "";
    if (!code) {
      const reply = "Send /start <code> with the code shown in LifeOS Autopilot settings.";
      await sendTelegramMessage(chatId, reply, now);
      return { handled: true, action: "invalid", reply };
    }
    const result = await consumeTelegramLinkCode(code, chatId, msg?.from?.username ?? null, now);
    const reply = result.ok
      ? "LifeOS autopilot linked. You will receive briefs and reminders here."
      : "That link code is invalid or expired. Generate a new one in LifeOS.";
    await sendTelegramMessage(chatId, reply, now);
    return result.ok
      ? { handled: true, action: "linked", userId: result.userId, reply }
      : { handled: true, action: "invalid", reply };
  }
  return { handled: false, action: "ignored" };
}
