import { z } from "zod";

import { AI_PROVIDERS, type AiProvider } from "@/config/ai-providers";
import { AUTO_APPROVABLE_TOOLS } from "./tools/catalog";

export { AI_PROVIDERS, type AiProvider };

/**
 * AI preferences (spec §8, ADR-073): the non-secret half of the copilot settings, stored as JSON
 * in `user_settings.ai_prefs`. The provider **key** never lives here — it is encrypted in
 * `ai_credentials` (ADR-074). Provider metadata lives in the pure ADR-154 registry.
 */

const autoApproveEnum = z.enum(AUTO_APPROVABLE_TOOLS as unknown as [string, ...string[]]);

export const aiPrefsSchema = z.object({
  provider: z.enum(AI_PROVIDERS).optional(),
  /** Model id for the selected provider (e.g. `gpt-5-mini`, `deepseek-v4.1-flash`). */
  model: z.string().min(1).max(200).optional(),
  /**
   * Wire shape for the selected model when the provider speaks more than one (Command Code,
   * ADR-134/154). Captured from the live catalog bound to the model id, so a stale shape cannot
   * be applied to a different model; absent means the documented naming heuristic.
   */
  modelShape: z
    .object({
      model: z.string().min(1).max(200),
      shape: z.enum(["openai", "anthropic"]),
    })
    .optional(),
  /** Low-risk write tools that run without a prompt (spec §8). Destructive tools are never here. */
  autoApprove: z.array(autoApproveEnum).max(AUTO_APPROVABLE_TOOLS.length).default([]),
  /** Whether the copilot may keep durable memory items (spec §8). */
  memoryEnabled: z.boolean().default(false),
  /**
   * Ask Command Code for zero data retention and no prompt training (ADR-134). Off by default,
   * because it is a routing constraint: their docs are explicit that a model with no ZDR-capable
   * upstream **fails with a 422** rather than quietly falling back, and that turning it on can change
   * which upstream serves a request and therefore what it costs. A default of "on" would be a
   * default of "some requests start failing", which is nobody's idea of a sensible default.
   */
  commandCodeZdr: z.boolean().default(false),
  /** Proactive, off by default (spec §8): morning brief delivery. */
  morningBrief: z.enum(["off", "in_app", "email"]).default("off"),
  /** Proactive, off by default (spec §8): Friday review draft. */
  fridayReview: z.boolean().default(false),
});

export type AiPrefs = z.infer<typeof aiPrefsSchema>;

export const DEFAULT_AI_PREFS: AiPrefs = aiPrefsSchema.parse({});

/**
 * Parse the stored JSON liberally: a hand-edited or older column falls back to defaults rather
 * than breaking every copilot call (the same posture as `parseThemeOverrides`).
 */
export function parseAiPrefs(raw: string | null | undefined): AiPrefs {
  if (!raw) return DEFAULT_AI_PREFS;
  try {
    const parsed = aiPrefsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULT_AI_PREFS;
  } catch {
    return DEFAULT_AI_PREFS;
  }
}
