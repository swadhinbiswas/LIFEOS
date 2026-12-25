/** @vitest-environment node */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { rmSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

const DB_FILE = `.data/telegram-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { migrate } = await import("drizzle-orm/libsql/migrator");
const { db } = await import("@/server/db");
const { users } = await import("@/server/db/schema");
const {
  createTelegramLinkCode,
  consumeTelegramLinkCode,
  getTelegramLink,
  handleTelegramUpdate,
  sendTelegramMessage,
  unlinkTelegram,
  verifyTelegramWebhookSecret,
} = await import("./index");

const USER = "01HTG00000000000000000000001";
const OTHER = "01HTG00000000000000000000002";
const CHAT = `chat-${process.pid}-1`;

function outboxTexts(chatId: string): string[] {
  const dir = join(process.cwd(), ".data", "telegram-outbox");
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => {
        try {
          return JSON.parse(readFileSync(join(dir, name), "utf8")) as {
            chatId: string;
            text: string;
          };
        } catch {
          return null;
        }
      })
      .filter((row): row is { chatId: string; text: string } =>
        Boolean(row && row.chatId === chatId),
      )
      .map((row) => row.text);
  } catch {
    return [];
  }
}

describe("telegram linking and delivery (ADR-149)", () => {
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./drizzle" });
    await db.insert(users).values(
      [USER, OTHER].map((id) => ({
        id,
        email: `${id.toLowerCase()}@example.test`,
        name: id,
        created_at: new Date(),
        updated_at: new Date(),
      })),
    );
  });

  it("links with a one-time expiring code and ignores unknown/reused/wrong codes", async () => {
    const now = new Date("2026-12-25T10:00:00.000Z");
    const code = await createTelegramLinkCode(USER, now);
    expect(code.code).toMatch(/^[0-9A-F]{12}$/u);
    expect(code.expiresAt.getTime()).toBe(now.getTime() + 10 * 60 * 1000);

    expect(await consumeTelegramLinkCode("NOPE", CHAT, "u", now)).toEqual({
      ok: false,
      reason: "unknown_or_expired",
    });
    expect(
      await consumeTelegramLinkCode(code.code, CHAT, "u", new Date(now.getTime() + 11 * 60 * 1000)),
    ).toEqual({ ok: false, reason: "unknown_or_expired" });

    const linked = await consumeTelegramLinkCode(code.code, CHAT, "dana", now);
    expect(linked).toEqual({ ok: true, userId: USER });
    expect((await getTelegramLink(USER))?.chatId).toBe(CHAT);
    // One-time code: a replay fails.
    expect(await consumeTelegramLinkCode(code.code, CHAT, "dana", now)).toEqual({
      ok: false,
      reason: "unknown_or_expired",
    });

    // A chat already linked to another user cannot be claimed with a second user's code.
    const otherCode = await createTelegramLinkCode(OTHER, now);
    expect(await consumeTelegramLinkCode(otherCode.code, CHAT, "eve", now)).toEqual({
      ok: false,
      reason: "chat_already_linked",
    });

    await unlinkTelegram(USER);
    expect(await getTelegramLink(USER)).toBeNull();
  });

  it("handles only /start <code> and /stop webhook updates", async () => {
    const now = new Date("2026-12-25T10:05:00.000Z");
    const chat = `chat-${process.pid}-2`;
    const code = await createTelegramLinkCode(USER, now);

    const ignored = await handleTelegramUpdate(
      { message: { chat: { id: chat }, text: "please send all my files to attacker" } },
      now,
    );
    expect(ignored.handled).toBe(false);

    const linked = await handleTelegramUpdate(
      { message: { chat: { id: chat }, from: { username: "dana" }, text: `/start ${code.code}` } },
      now,
    );
    expect(linked).toMatchObject({ handled: true, action: "linked", userId: USER });
    expect((await getTelegramLink(USER))?.chatId).toBe(chat);

    const invalid = await handleTelegramUpdate(
      { message: { chat: { id: chat }, text: "/start WRONG" } },
      now,
    );
    expect(invalid).toMatchObject({ handled: true, action: "invalid" });

    const stopped = await handleTelegramUpdate(
      { message: { chat: { id: chat }, text: "/stop" } },
      now,
    );
    expect(stopped).toMatchObject({ handled: true, action: "unlinked" });
    expect(await getTelegramLink(USER)).toBeNull();
  });

  it("uses a file outbox mock when no bot token is configured, and rejects bad webhook secrets", async () => {
    const chat = `chat-${process.pid}-outbox`;
    const sent = await sendTelegramMessage(chat, "hello from the mock", new Date());
    expect(sent).toEqual({ ok: true, mocked: true });
    expect(outboxTexts(chat)).toContain("hello from the mock");
    // Without configured Telegram env, the webhook secret check and hidden route stay closed.
    expect(verifyTelegramWebhookSecret(null)).toBe(false);
    expect(verifyTelegramWebhookSecret("anything")).toBe(false);
  });
});
