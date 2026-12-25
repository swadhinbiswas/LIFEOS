#!/usr/bin/env node
/**
 * Autopilot worker loop (ADR-146/152).
 *
 * Calls the CRON_SECRET-guarded `/api/cron/autopilot` endpoint on an interval instead of running a
 * second scheduler process. Every tick is idempotent on the server (dedupe keys + atomic claim), so
 * an external cron and this worker can overlap safely. Run with `--once` for a single pass.
 *
 * Secrets (CRON_SECRET) are read from env and never logged. The bot/provider tokens stay in the
 * web app; this process only knows the app URL and the cron secret.
 */
import { writeFileSync } from "node:fs";

const APP_URL = (
  process.env.AUTOPILOT_APP_URL ??
  process.env.APP_URL ??
  process.env.LIFEOS_URL ??
  "http://127.0.0.1:3000"
).replace(/\/$/u, "");
const SECRET = process.env.CRON_SECRET ?? "";
const HEARTBEAT_FILE = process.env.AUTOPILOT_HEARTBEAT_FILE ?? "/tmp/autopilot-worker-health";
const rawInterval = Number(process.env.AUTOPILOT_TICK_SECONDS ?? 60);
const INTERVAL_MS = Math.max(5, Number.isFinite(rawInterval) ? rawInterval : 60) * 1_000;
const ONCE = process.argv.includes("--once");

if (!SECRET) {
  console.error("[autopilot-worker] CRON_SECRET is not set; refusing to start");
  process.exit(1);
}

let stopping = false;
let timer = null;

async function tick() {
  try {
    const response = await fetch(`${APP_URL}/api/cron/autopilot`, {
      headers: { authorization: `Bearer ${SECRET}` },
      // A full batch can run several jobs (each up to its own 60s handler timeout); 5 minutes
      // avoids aborting a healthy tick at 30 seconds (ADR-159).
      signal: AbortSignal.timeout(300_000),
    });
    if (!response.ok) {
      console.error(`[autopilot-worker] tick failed with HTTP ${response.status}`);
      return;
    }
    const body = await response.json();
    writeFileSync(HEARTBEAT_FILE, `${new Date().toISOString()}\n`, "utf8");
    console.info(
      `[autopilot-worker] tick ok disabled=${Boolean(body.disabled)} scheduled=${Number(body.scheduled ?? 0)} processed=${Number(body.processed ?? 0)} succeeded=${Number(body.succeeded ?? 0)} retried=${Number(body.retried ?? 0)} dead=${Number(body.dead ?? 0)}`,
    );
  } catch (error) {
    // A network error's message names the URL but not the Authorization header; log type only.
    console.error(`[autopilot-worker] tick error: ${error?.name ?? "Error"}`);
  }
}

async function main() {
  if (ONCE) {
    await tick();
    return;
  }
  console.info(`[autopilot-worker] started; ticking every ${INTERVAL_MS / 1000}s`);
  const loop = async () => {
    if (stopping) return;
    await tick();
    if (stopping) return;
    timer = setTimeout(() => void loop(), INTERVAL_MS);
  };
  await loop();
}

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    stopping = true;
    if (timer) clearTimeout(timer);
    process.exit(0);
  });
}

await main();
