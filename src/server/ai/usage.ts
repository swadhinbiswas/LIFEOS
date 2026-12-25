import { and, eq, gte, lt, sql } from "drizzle-orm";

import { AI_LIMITS } from "@/config/ai";
import { AUTOPILOT_DEFAULTS } from "@/config/autopilot";
import { env } from "@/env";
import { newId } from "@/lib/id";
import {
  DEFAULT_TIME_ZONE,
  dayKeyInTimeZone,
  endOfDayInTimeZone,
  startOfDayInTimeZone,
} from "@/lib/timezone";
import { db } from "@/server/db";
import { ai_usage } from "@/server/db/schema";

/**
 * Per-user AI usage (spec §8 "rate-limit and budget-cap per user", §8 "rough token cost"). One row
 * per completed run; `usageThisMonth` is what the settings page and the budget check read.
 * `cost_micros` stays 0 until a price can be sourced — we never invent a number (spec §1).
 */

export interface UsageInput {
  conversationId?: string | null;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costMicros?: number;
}

export async function recordUsage(userId: string, input: UsageInput): Promise<void> {
  await db.insert(ai_usage).values({
    id: newId(),
    user_id: userId,
    conversation_id: input.conversationId ?? null,
    provider: input.provider,
    model: input.model,
    input_tokens: Math.max(0, Math.round(input.inputTokens)),
    output_tokens: Math.max(0, Math.round(input.outputTokens)),
    cost_micros: Math.max(0, Math.round(input.costMicros ?? 0)),
  });
}

export interface UsageSummary {
  runs: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
}

const startOfUtcMonth = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

export async function usageThisMonth(
  userId: string,
  now: Date = new Date(),
): Promise<UsageSummary> {
  const [row] = await db
    .select({
      runs: sql<number>`count(*)`,
      inputTokens: sql<number>`coalesce(sum(${ai_usage.input_tokens}), 0)`,
      outputTokens: sql<number>`coalesce(sum(${ai_usage.output_tokens}), 0)`,
      costMicros: sql<number>`coalesce(sum(${ai_usage.cost_micros}), 0)`,
    })
    .from(ai_usage)
    .where(and(eq(ai_usage.user_id, userId), gte(ai_usage.created_at, startOfUtcMonth(now))));

  return {
    runs: Number(row?.runs ?? 0),
    inputTokens: Number(row?.inputTokens ?? 0),
    outputTokens: Number(row?.outputTokens ?? 0),
    costMicros: Number(row?.costMicros ?? 0),
  };
}

/** Budget check run before every copilot turn. A 0 ceiling means "no ceiling yet". */
export async function withinBudget(
  userId: string,
  now: Date = new Date(),
): Promise<{ ok: boolean; summary: UsageSummary }> {
  const summary = await usageThisMonth(userId, now);
  const overRuns = AI_LIMITS.runsPerMonth > 0 && summary.runs >= AI_LIMITS.runsPerMonth;
  const overCost =
    AI_LIMITS.costMicrosPerMonth > 0 && summary.costMicros >= AI_LIMITS.costMicrosPerMonth;
  return { ok: !overRuns && !overCost, summary };
}

/** Usage in the user's local calendar day (ADR-151 daily AI ceiling). */
export async function usageToday(
  userId: string,
  now: Date = new Date(),
  timeZone: string = DEFAULT_TIME_ZONE,
): Promise<UsageSummary> {
  const day = dayKeyInTimeZone(now, timeZone);
  const from = startOfDayInTimeZone(day, timeZone);
  const to = endOfDayInTimeZone(day, timeZone);
  const [row] = await db
    .select({
      runs: sql<number>`count(*)`,
      inputTokens: sql<number>`coalesce(sum(${ai_usage.input_tokens}), 0)`,
      outputTokens: sql<number>`coalesce(sum(${ai_usage.output_tokens}), 0)`,
      costMicros: sql<number>`coalesce(sum(${ai_usage.cost_micros}), 0)`,
    })
    .from(ai_usage)
    .where(
      and(
        eq(ai_usage.user_id, userId),
        gte(ai_usage.created_at, from),
        lt(ai_usage.created_at, to),
      ),
    );
  return {
    runs: Number(row?.runs ?? 0),
    inputTokens: Number(row?.inputTokens ?? 0),
    outputTokens: Number(row?.outputTokens ?? 0),
    costMicros: Number(row?.costMicros ?? 0),
  };
}

export interface DailyBudgetLimits {
  /** 0 disables the run ceiling. */
  runs: number;
  /** 0 disables the cost ceiling (cost stays 0 until a priced provider is configured). */
  costMicros: number;
}

export function defaultDailyBudgetLimits(): DailyBudgetLimits {
  return {
    runs: env.AUTOPILOT_DAILY_AI_RUNS ?? AUTOPILOT_DEFAULTS.dailyAiRuns,
    costMicros: env.AUTOPILOT_DAILY_AI_BUDGET_MICROS ?? AUTOPILOT_DEFAULTS.dailyAiBudgetMicros,
  };
}

/**
 * Daily AI ceiling used by both the copilot and autopilot helpers (ADR-151). Exceeding either
 * the per-day run count or the cost ceiling closes the door for the rest of the local day.
 */
export async function withinDailyBudget(
  userId: string,
  now: Date = new Date(),
  options: { timeZone?: string; limits?: DailyBudgetLimits } = {},
): Promise<{ ok: boolean; summary: UsageSummary; limits: DailyBudgetLimits }> {
  const limits = options.limits ?? defaultDailyBudgetLimits();
  const summary = await usageToday(userId, now, options.timeZone ?? DEFAULT_TIME_ZONE);
  const overRuns = limits.runs > 0 && summary.runs >= limits.runs;
  const overCost = limits.costMicros > 0 && summary.costMicros >= limits.costMicros;
  return { ok: !overRuns && !overCost, summary, limits };
}
