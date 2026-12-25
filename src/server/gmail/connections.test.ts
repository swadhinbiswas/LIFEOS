/** @vitest-environment node */
import { rmSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

const DB_FILE = `.data/gmail-connections-int-${process.pid}`;
process.env.DATABASE_URL = `file:${DB_FILE}.db`;
for (const suffix of ["", "-journal", "-wal", "-shm"]) {
  rmSync(`${DB_FILE}.db${suffix}`, { force: true });
}

const { migrate } = await import("drizzle-orm/libsql/migrator");
const { db } = await import("@/server/db");
const { users } = await import("@/server/db/schema");
const { GMAIL_LABEL_SCOPES, GMAIL_SCOPES } = await import("./client");
const { disconnectGmail, getGmailAccessToken, getGmailConnectionView, saveGmailConnection } =
  await import("./connections");

const USER = "01HGMCONN000000000000000001";

describe("Gmail connection label-write-back capability (ADR-157)", () => {
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./drizzle" });
    await db.insert(users).values({
      id: USER,
      email: "gmail-conn@example.test",
      name: "Gmail Conn",
      created_at: new Date(),
      updated_at: new Date(),
    });
  });

  it("derives label write-back from granted scopes, not from a stored flag", async () => {
    await saveGmailConnection(USER, {
      email: "user@gmail.example.test",
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresAt: null,
      scopes: [...GMAIL_SCOPES],
    });
    expect(await getGmailConnectionView(USER)).toMatchObject({
      connected: true,
      labelWriteBack: false,
      scopes: [...GMAIL_SCOPES],
    });

    await saveGmailConnection(USER, {
      email: "user@gmail.example.test",
      accessToken: "access-2",
      refreshToken: "refresh-2",
      expiresAt: null,
      scopes: [...GMAIL_LABEL_SCOPES],
    });
    expect(await getGmailConnectionView(USER)).toMatchObject({
      connected: true,
      labelWriteBack: true,
      scopes: [...GMAIL_LABEL_SCOPES],
    });

    await disconnectGmail(USER);
    expect(await getGmailConnectionView(USER)).toMatchObject({
      connected: false,
      labelWriteBack: false,
    });
  });

  it("preserves stored gmail.modify scope when a refresh response omits scope", async () => {
    const past = new Date("2020-01-01T00:00:00.000Z");
    await saveGmailConnection(USER, {
      email: "user@gmail.example.test",
      accessToken: "old-access",
      refreshToken: "refresh-token",
      expiresAt: past,
      scopes: [...GMAIL_LABEL_SCOPES],
    });
    const auth = await getGmailAccessToken(USER, new Date("2026-12-25T10:00:00.000Z"), {
      refresh: async () => ({
        accessToken: "new-access",
        refreshToken: "new-refresh",
        expiresAt: new Date("2026-12-26T10:00:00.000Z"),
        scopes: [],
      }),
    });
    expect(auth).toEqual({ ok: true, accessToken: "new-access" });
    const view = await getGmailConnectionView(USER);
    expect(view.labelWriteBack).toBe(true);
    expect(view.scopes).toEqual([...GMAIL_LABEL_SCOPES]);
  });
});
