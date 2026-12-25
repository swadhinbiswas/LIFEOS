import { and, asc, desc, eq, isNull, lt, lte, sql } from "drizzle-orm";

import { AUTOPILOT_QUEUE } from "@/config/autopilot";
import { newId } from "@/lib/id";
import { db } from "@/server/db";
import { autopilot_job_logs, autopilot_jobs } from "@/server/db/schema";

/**
 * SQLite-backed job queue (ADR-146). Dedupe is a unique `(user_id, dedupe_key)`, claiming is one
 * atomic UPDATE … RETURNING, retries back off exponentially and every attempt writes a log row.
 * Handlers are passed in by the caller so this module stays free of feature imports and tests can
 * drive it with fake handlers.
 */

export type JobRow = typeof autopilot_jobs.$inferSelect;
export type JobLogRow = typeof autopilot_job_logs.$inferSelect;
export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "dead" | "cancelled";
export type JobLogLevel = "info" | "warn" | "error";

export interface JobContext {
  job: JobRow;
  userId: string;
  payload: Record<string, unknown>;
  now: Date;
  log: (level: JobLogLevel, message: string, detail?: unknown) => Promise<void>;
}

export interface JobOutcome {
  /** Optional one-line note recorded in the log, useful for skipped integrations. */
  note?: string;
}

export type JobHandler = (context: JobContext) => Promise<JobOutcome | void>;
export type JobHandlers = Record<string, JobHandler>;

export interface EnqueueJobInput {
  kind: string;
  payload?: Record<string, unknown>;
  runAt?: Date;
  dedupeKey?: string | null;
  maxAttempts?: number;
}

export interface ProcessResult {
  jobId: string;
  userId: string;
  kind: string;
  status: "succeeded" | "retry" | "dead" | "cancelled";
  error?: string;
  durationMs: number;
}

const truncate = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

function parsePayload(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

async function writeLog(
  jobId: string,
  userId: string,
  level: JobLogLevel,
  message: string,
  detail?: unknown,
): Promise<void> {
  const serialized =
    detail === undefined
      ? null
      : truncate(typeof detail === "string" ? detail : JSON.stringify(detail), 4_000);
  await db.insert(autopilot_job_logs).values({
    id: newId(),
    job_id: jobId,
    user_id: userId,
    level,
    message: truncate(message, 500),
    detail: serialized,
  });
}

export async function writeJobLog(
  jobId: string,
  userId: string,
  level: JobLogLevel,
  message: string,
  detail?: unknown,
): Promise<void> {
  await writeLog(jobId, userId, level, message, detail);
}

/** Enqueue a job; duplicate `(user_id, dedupe_key)` returns null and creates nothing. */
export async function enqueueJob(userId: string, input: EnqueueJobInput): Promise<JobRow | null> {
  const kind = input.kind.trim();
  if (!kind || kind.length > 80) throw new Error("job kind is required");
  const payload = JSON.stringify(input.payload ?? {});
  if (payload.length > 32_000) throw new Error("job payload is too large");

  const now = new Date();
  const [row] = await db
    .insert(autopilot_jobs)
    .values({
      id: newId(),
      user_id: userId,
      kind,
      payload,
      status: "queued",
      attempts: 0,
      max_attempts: Math.max(1, Math.min(10, input.maxAttempts ?? AUTOPILOT_QUEUE.maxAttempts)),
      run_at: input.runAt ?? now,
      dedupe_key: input.dedupeKey?.trim() || null,
      created_at: now,
      updated_at: now,
    })
    .onConflictDoNothing({ target: [autopilot_jobs.user_id, autopilot_jobs.dedupe_key] })
    .returning();
  return row ?? null;
}

/**
 * Reclaim jobs whose worker disappeared (stale `running` lock), then atomically claim due rows.
 * An UPDATE conditioned on `status = 'queued'` is the lock: a second worker's update matches zero
 * rows and returns nothing for that id.
 */
export async function claimDueJobs(
  now: Date = new Date(),
  workerId: string = `worker-${process.pid}`,
  limit: number = AUTOPILOT_QUEUE.claimBatch,
): Promise<JobRow[]> {
  const staleBefore = new Date(now.getTime() - AUTOPILOT_QUEUE.staleLockMs);
  await db
    .update(autopilot_jobs)
    .set({
      status: "queued",
      locked_by: null,
      locked_at: null,
      run_at: now,
      last_error: "reclaimed after stale lock",
      updated_at: now,
    })
    .where(and(eq(autopilot_jobs.status, "running"), lt(autopilot_jobs.locked_at, staleBefore)));

  const candidates = await db
    .select({ id: autopilot_jobs.id })
    .from(autopilot_jobs)
    .where(
      and(
        eq(autopilot_jobs.status, "queued"),
        lte(autopilot_jobs.run_at, now),
        sql`${autopilot_jobs.attempts} < ${autopilot_jobs.max_attempts}`,
      ),
    )
    .orderBy(asc(autopilot_jobs.run_at), asc(autopilot_jobs.created_at))
    .limit(Math.max(1, limit) * 3);

  const claimed: JobRow[] = [];
  for (const candidate of candidates) {
    if (claimed.length >= limit) break;
    const [row] = await db
      .update(autopilot_jobs)
      .set({
        status: "running",
        locked_by: workerId,
        locked_at: now,
        started_at: now,
        attempts: sql`${autopilot_jobs.attempts} + 1`,
        updated_at: now,
      })
      .where(and(eq(autopilot_jobs.id, candidate.id), eq(autopilot_jobs.status, "queued")))
      .returning();
    if (row) claimed.push(row);
  }
  return claimed;
}

async function succeedJob(job: JobRow, now: Date, note?: string): Promise<void> {
  await db
    .update(autopilot_jobs)
    .set({
      status: "succeeded",
      locked_by: null,
      locked_at: null,
      finished_at: now,
      last_error: null,
      updated_at: now,
    })
    .where(eq(autopilot_jobs.id, job.id));
  if (note) await writeLog(job.id, job.user_id, "info", note);
}

async function cancelJob(job: JobRow, now: Date, reason: string): Promise<void> {
  await db
    .update(autopilot_jobs)
    .set({
      status: "cancelled",
      locked_by: null,
      locked_at: null,
      finished_at: now,
      last_error: reason,
      updated_at: now,
    })
    .where(eq(autopilot_jobs.id, job.id));
  await writeLog(job.id, job.user_id, "warn", `cancelled: ${reason}`);
}

async function failJob(
  job: JobRow,
  now: Date,
  error: string,
): Promise<{ status: "retry" | "dead"; nextRunAt?: Date }> {
  const message = truncate(error, 1_000);
  if (job.attempts < job.max_attempts) {
    const delay =
      AUTOPILOT_QUEUE.retryBackoffSeconds[
        Math.min(job.attempts - 1, AUTOPILOT_QUEUE.retryBackoffSeconds.length - 1)
      ] ?? AUTOPILOT_QUEUE.retryBackoffSeconds.at(-1)!;
    const nextRunAt = new Date(now.getTime() + delay * 1_000);
    await db
      .update(autopilot_jobs)
      .set({
        status: "queued",
        locked_by: null,
        locked_at: null,
        run_at: nextRunAt,
        last_error: message,
        updated_at: now,
      })
      .where(eq(autopilot_jobs.id, job.id));
    await writeLog(
      job.id,
      job.user_id,
      "warn",
      `attempt ${job.attempts}/${job.max_attempts} failed; retry in ${delay}s`,
      message,
    );
    return { status: "retry", nextRunAt };
  }

  await db
    .update(autopilot_jobs)
    .set({
      status: "dead",
      locked_by: null,
      locked_at: null,
      finished_at: now,
      last_error: message,
      updated_at: now,
    })
    .where(eq(autopilot_jobs.id, job.id));
  await writeLog(
    job.id,
    job.user_id,
    "error",
    `attempt ${job.attempts}/${job.max_attempts} failed permanently`,
    message,
  );
  return { status: "dead" };
}

const runWithTimeout = async <T>(promise: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`job timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export interface ProcessOptions {
  now?: Date;
  workerId?: string;
  limit?: number;
  handlers: JobHandlers;
  timeoutMs?: number;
  /** Optional per-user pause check (kill switch); a skipped job is cancelled, not retried. */
  skipUser?: (userId: string) => Promise<{ skip: boolean; reason?: string }>;
}

/** Claim and execute due jobs once. Never throws for a single job failure. */
export async function processDueJobs(options: ProcessOptions): Promise<ProcessResult[]> {
  const now = options.now ?? new Date();
  const workerId = options.workerId ?? `worker-${process.pid}`;
  const limit = options.limit ?? AUTOPILOT_QUEUE.claimBatch;
  const jobs = await claimDueJobs(now, workerId, limit);
  const results: ProcessResult[] = [];

  for (const job of jobs) {
    const started = Date.now();
    const payload = parsePayload(job.payload);
    const log = (level: JobLogLevel, message: string, detail?: unknown) =>
      writeLog(job.id, job.user_id, level, message, detail);

    try {
      const skip = options.skipUser ? await options.skipUser(job.user_id) : { skip: false };
      if (skip.skip) {
        await cancelJob(job, now, skip.reason ?? "paused");
        results.push({
          jobId: job.id,
          userId: job.user_id,
          kind: job.kind,
          status: "cancelled",
          error: skip.reason,
          durationMs: Date.now() - started,
        });
        continue;
      }

      const handler = options.handlers[job.kind];
      if (!handler) throw new Error(`no handler registered for job kind "${job.kind}"`);

      const outcome = await runWithTimeout(
        handler({ job, userId: job.user_id, payload, now, log }),
        options.timeoutMs ?? 60_000,
      );
      await succeedJob(job, now, outcome?.note);
      results.push({
        jobId: job.id,
        userId: job.user_id,
        kind: job.kind,
        status: "succeeded",
        durationMs: Date.now() - started,
      });
    } catch (caught) {
      const message = errorMessage(caught);
      const failure = await failJob(job, now, message);
      results.push({
        jobId: job.id,
        userId: job.user_id,
        kind: job.kind,
        status: failure.status,
        error: message,
        durationMs: Date.now() - started,
      });
    }
  }
  return results;
}

export async function listJobs(
  userId: string,
  options: { limit?: number; status?: string } = {},
): Promise<JobRow[]> {
  const filters = [eq(autopilot_jobs.user_id, userId)];
  if (options.status) filters.push(eq(autopilot_jobs.status, options.status));
  return db
    .select()
    .from(autopilot_jobs)
    .where(and(...filters))
    .orderBy(desc(autopilot_jobs.created_at))
    .limit(Math.min(options.limit ?? 50, 200));
}

export async function listJobLogs(
  userId: string,
  options: { jobId?: string; limit?: number; level?: JobLogLevel } = {},
): Promise<JobLogRow[]> {
  const filters = [eq(autopilot_job_logs.user_id, userId)];
  if (options.jobId) filters.push(eq(autopilot_job_logs.job_id, options.jobId));
  if (options.level) filters.push(eq(autopilot_job_logs.level, options.level));
  return db
    .select()
    .from(autopilot_job_logs)
    .where(and(...filters))
    .orderBy(desc(autopilot_job_logs.created_at))
    .limit(Math.min(options.limit ?? 50, 200));
}

/** Error rows (failed/dead jobs + error logs) for the dashboard errors panel. */
export async function listRecentErrors(
  userId: string,
  limit = 20,
): Promise<Array<{ id: string; source: string; message: string; createdAt: Date }>> {
  const [deadJobs, errorLogs] = await Promise.all([
    db
      .select({
        id: autopilot_jobs.id,
        kind: autopilot_jobs.kind,
        lastError: autopilot_jobs.last_error,
        finishedAt: autopilot_jobs.finished_at,
        updatedAt: autopilot_jobs.updated_at,
      })
      .from(autopilot_jobs)
      .where(and(eq(autopilot_jobs.user_id, userId), eq(autopilot_jobs.status, "dead")))
      .orderBy(desc(autopilot_jobs.updated_at))
      .limit(limit),
    db
      .select()
      .from(autopilot_job_logs)
      .where(and(eq(autopilot_job_logs.user_id, userId), eq(autopilot_job_logs.level, "error")))
      .orderBy(desc(autopilot_job_logs.created_at))
      .limit(limit),
  ]);

  return [
    ...deadJobs.map((row) => ({
      id: `job:${row.id}`,
      source: `job ${row.kind}`,
      message: row.lastError ?? "job failed permanently",
      createdAt: row.finishedAt ?? row.updatedAt,
    })),
    ...errorLogs.map((row) => ({
      id: `log:${row.id}`,
      source: `job log ${row.job_id}`,
      message: row.message,
      createdAt: row.created_at,
    })),
  ]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, limit);
}

/** Delete old terminal jobs (keeps the queue table bounded); logs cascade. */
export async function pruneFinishedJobs(now: Date, olderThanDays = 30): Promise<number> {
  const cutoff = new Date(now.getTime() - olderThanDays * 24 * 60 * 60 * 1000);
  const deleted = await db
    .delete(autopilot_jobs)
    .where(
      and(
        lt(autopilot_jobs.finished_at, cutoff),
        sql`${autopilot_jobs.status} in ('succeeded', 'failed', 'dead', 'cancelled')`,
      ),
    )
    .returning({ id: autopilot_jobs.id });
  return deleted.length;
}

export const pendingJobCount = async (userId: string): Promise<number> => {
  const [row] = await db
    .select({ count: sql<number>`count(*)` })
    .from(autopilot_jobs)
    .where(
      and(
        eq(autopilot_jobs.user_id, userId),
        sql`${autopilot_jobs.status} in ('queued', 'running')`,
        isNull(autopilot_jobs.finished_at),
      ),
    );
  return Number(row?.count ?? 0);
};
