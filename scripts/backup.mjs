#!/usr/bin/env node
/**
 * Local SQLite backup loop (ADR-152).
 *
 * Uses `VACUUM INTO` for a consistent snapshot even while the app is writing (no copying a live
 * WAL database with missing sidecar files), copies the attachments directory when present, writes a
 * small manifest, and prunes snapshots older than BACKUP_KEEP_DAYS.
 *
 * Remote `libsql://` / `https://` databases are deliberately skipped: copying a remote database is
 * the provider's backup feature, not something this script can do with a local SQL statement.
 * No environment secrets are written to the backup or manifest.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
const BACKUP_DIR = resolve(process.env.BACKUP_DIR ?? ".data/backups");
const KEEP_DAYS = Math.max(1, Number(process.env.BACKUP_KEEP_DAYS ?? 7) || 7);
const rawInterval = Number(process.env.BACKUP_INTERVAL_SECONDS ?? 86_400);
const INTERVAL_MS = Math.max(60, Number.isFinite(rawInterval) ? rawInterval : 86_400) * 1_000;
const HEARTBEAT_FILE = process.env.BACKUP_HEARTBEAT_FILE ?? "/tmp/lifeos-backup-health";
const ONCE = process.argv.includes("--once");
const ATTACHMENTS_DIR = process.env.ATTACHMENTS_DIR ?? "/data/attachments";

const isRemote = /^(libsql|https?):\/\//u.test(DATABASE_URL);

function stamp(now = new Date()) {
  return now
    .toISOString()
    .replace(/[-:]/gu, "")
    .replace(/\.\d+Z$/u, "Z");
}

function prune(now = Date.now()) {
  if (!existsSync(BACKUP_DIR)) return 0;
  const cutoff = now - KEEP_DAYS * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const name of readdirSync(BACKUP_DIR)) {
    if (!/^(lifeos-|attachments-)/u.test(name)) continue;
    const target = join(BACKUP_DIR, name);
    try {
      if (statSync(target).mtimeMs < cutoff) {
        rmSync(target, { recursive: true, force: true });
        removed += 1;
      }
    } catch {
      // A racing prune or vanished file is not a backup failure.
    }
  }
  return removed;
}

async function backupOnce() {
  if (!DATABASE_URL) throw new Error("DATABASE_URL is not set");
  if (isRemote) {
    console.info("[backup] remote database detected; use provider backups (skipped)");
    writeFileSync(HEARTBEAT_FILE, `${new Date().toISOString()}\n`, "utf8");
    return { skipped: true, files: [] };
  }
  if (!DATABASE_URL.startsWith("file:")) {
    throw new Error("DATABASE_URL must be a file: URL for local backups");
  }
  const dbPath = DATABASE_URL.slice("file:".length).split("?")[0];
  if (!dbPath || !existsSync(dbPath)) {
    throw new Error(`database file not found at ${dbPath || "(empty path)"}`);
  }

  mkdirSync(BACKUP_DIR, { recursive: true });
  const now = new Date();
  const stampValue = stamp(now);
  let dbTarget = join(BACKUP_DIR, `lifeos-${stampValue}.db`);
  if (existsSync(dbTarget)) dbTarget = join(BACKUP_DIR, `lifeos-${stampValue}-${process.pid}.db`);

  const { createClient } = await import("@libsql/client");
  const client = createClient({ url: DATABASE_URL });
  try {
    const escaped = dbTarget.replace(/'/gu, "''");
    await client.execute(`VACUUM INTO '${escaped}'`);
  } finally {
    client.close();
  }

  const files = [dbTarget];
  let attachmentsName = null;
  if (existsSync(ATTACHMENTS_DIR)) {
    attachmentsName = `attachments-${stampValue}`;
    const attachTarget = join(BACKUP_DIR, attachmentsName);
    cpSync(ATTACHMENTS_DIR, attachTarget, { recursive: true });
    files.push(attachTarget);
  }

  const manifest = {
    createdAt: now.toISOString(),
    database: dbTarget.slice(BACKUP_DIR.length + 1),
    attachments: attachmentsName,
    keepDays: KEEP_DAYS,
  };
  writeFileSync(
    join(BACKUP_DIR, `lifeos-${stampValue}.json`),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  const removed = prune(now.getTime());
  writeFileSync(HEARTBEAT_FILE, `${now.toISOString()}\n`, "utf8");
  console.info(
    `[backup] wrote ${dbTarget}${files.length > 1 ? " + attachments" : ""}; pruned ${removed}`,
  );
  return { skipped: false, files };
}

let stopping = false;
let timer = null;

async function loop() {
  if (ONCE) {
    try {
      await backupOnce();
    } catch (error) {
      console.error(`[backup] failed: ${error instanceof Error ? error.message : "unknown error"}`);
      process.exitCode = 1;
    }
    return;
  }
  const run = async () => {
    if (stopping) return;
    try {
      await backupOnce();
    } catch (error) {
      console.error(`[backup] failed: ${error instanceof Error ? error.message : "unknown error"}`);
    }
    if (stopping) return;
    timer = setTimeout(() => void run(), INTERVAL_MS);
  };
  await run();
}

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    stopping = true;
    if (timer) clearTimeout(timer);
    process.exit(0);
  });
}

await loop();
