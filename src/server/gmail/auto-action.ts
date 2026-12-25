import {
  evaluateAndRecordAction,
  markActionExecuted,
  markActionFailed,
} from "@/server/autopilot/actions";

/**
 * Shared Gmail AUTO-action helper (ADR-148/156/157/158). Evaluates the policy engine, records the
 * audited action, runs the side effect and marks executed/failed. Used identically by live triage
 * and manual label sync so both surfaces have the same idempotency and audit behaviour.
 */

export interface GmailAutoActionInput {
  action: string;
  summary: string;
  payload: Record<string, unknown>;
  dedupeKey: string;
  now: Date;
  timeZone: string;
}

export interface GmailAutoActionResult {
  ok: boolean;
  duplicate: boolean;
  result?: unknown;
  /** Existing row status when a dedupe key was already present (ADR-159 retry recovery). */
  existingStatus?: string;
}

export async function runGmailAutoAction(
  userId: string,
  input: GmailAutoActionInput,
  execute: () => Promise<unknown>,
): Promise<GmailAutoActionResult> {
  const evaluated = await evaluateAndRecordAction(userId, {
    action: input.action,
    source: "gmail",
    summary: input.summary,
    payload: input.payload,
    dedupeKey: input.dedupeKey,
    now: input.now,
    timeZone: input.timeZone,
  });
  if (!evaluated.created) {
    let previous: unknown;
    if (evaluated.row.result) {
      try {
        previous = JSON.parse(evaluated.row.result) as unknown;
      } catch {
        previous = undefined;
      }
    }
    return {
      ok: false,
      duplicate: true,
      existingStatus: evaluated.row.status,
      ...(previous === undefined ? {} : { result: previous }),
    };
  }
  if (!evaluated.mayExecute) {
    // Auto actions should never queue; if policy ever changes, leaving it queued is the safe outcome.
    return { ok: false, duplicate: false };
  }
  try {
    const result = await execute();
    await markActionExecuted(userId, evaluated.row.id, { result, now: input.now });
    return { ok: true, duplicate: false, result };
  } catch (error) {
    await markActionFailed(
      userId,
      evaluated.row.id,
      error instanceof Error ? error.message : String(error),
      input.now,
    );
    throw error;
  }
}
