import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

import { AI_PROVIDER_META, type AiProvider, type AiWireShape } from "@/config/ai-providers";
import { aiAllowPrivateProviderUrls, aiScripted, env } from "@/env";

import { COMMANDCODE_BASE_URL, looksLikeClaude, ZDR_HEADER } from "./commandcode";
import { getDecryptedCredential } from "./credentials";
import { safeProviderBaseUrl } from "./custom-endpoint";
import { OPENCODE_SESSION_HEADER, opencodeBaseUrl, opencodeSessionId } from "./opencode";
import type { AiPrefs } from "./prefs";
import { scriptedModel } from "./providers/scripted";

/**
 * Provider-agnostic model resolution (spec §8, ADR-075/154/155). Order:
 *   1. the user's own decrypted key for the selected provider,
 *   2. the operator's platform key for that provider (registry env keys),
 *   3. the deterministic scripted model when `AI_SCRIPTED=true`,
 *   4. otherwise `null` — the UI explains and links to `/settings/ai`.
 *
 * A provider is only usable when we also know a model id (from prefs, the credential, or the
 * operator default); we never invent a model name. Provider metadata lives in the pure registry;
 * adding a provider needs one registry entry and (for a new wire family) one builder branch.
 */

export type ModelSource = "byo" | "platform" | "scripted";

export interface ResolvedModel {
  model: LanguageModel;
  provider: string;
  modelId: string;
  source: ModelSource;
}

/** Verified 2026-09-25: https://openrouter.ai/docs/api-reference/overview */
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

const isProvider = (value: string | undefined): value is AiProvider =>
  value !== undefined && Object.prototype.hasOwnProperty.call(AI_PROVIDER_META, value);

const envValues = env as unknown as Record<string, string | undefined>;

/** Operator platform key for a provider, in registry priority order. */
export function platformKey(provider: AiProvider): string | undefined {
  for (const name of AI_PROVIDER_META[provider].envKeys) {
    const value = envValues[name];
    if (value) return value;
  }
  return undefined;
}

export interface BuildOptions {
  /** Command Code only: request zero data retention (ADR-134). */
  zdr?: boolean;
  /** Command Code / custom endpoints: explicit wire shape from the live catalog (ADR-154/155). */
  shape?: AiWireShape;
  /** Custom `compatible` endpoint base URL (ADR-155); env fallback otherwise. */
  baseUrl?: string;
  /** OpenCode routing/cache session id (ADR-154); stable hash-derived default. */
  sessionId?: string;
}

/** Exported so a test can prove the live request shape without a provider key. */
export function buildModel(
  provider: AiProvider,
  apiKey: string,
  modelId: string,
  options: BuildOptions = {},
): LanguageModel {
  switch (AI_PROVIDER_META[provider].wire) {
    case "openai":
      return createOpenAI({ apiKey })(modelId);
    case "anthropic":
      return createAnthropic({ apiKey })(modelId);
    case "google":
      return createGoogleGenerativeAI({ apiKey })(modelId);
    case "openrouter":
      return createOpenAICompatible({
        name: "openrouter",
        baseURL: OPENROUTER_BASE_URL,
        apiKey,
      })(modelId);
    case "commandcode": {
      // Two documented shapes behind one base URL. Their docs are explicit that a Claude model
      // answers on `/v1/messages` only and is a 400 on `/v1/chat/completions`, so the shape is part
      // of addressing rather than a detail. A catalog-chosen shape is used when present; the
      // naming rule is the documented fallback and is named as a rule.
      const headers = options.zdr ? { [ZDR_HEADER]: "1" } : undefined;
      const shape: AiWireShape =
        options.shape ?? (looksLikeClaude(modelId) ? "anthropic" : "openai");
      if (shape === "anthropic") {
        return createAnthropic({ apiKey, baseURL: COMMANDCODE_BASE_URL, headers })(modelId);
      }
      return createOpenAICompatible({
        name: "commandcode",
        baseURL: COMMANDCODE_BASE_URL,
        apiKey,
        ...(headers ? { headers } : {}),
      })(modelId);
    }
    case "opencode":
    case "opencode-go": {
      // OpenCode Console translates every paid/Go text model to this documented OpenAI-compatible
      // path, so no per-model path guessing is needed. Go requires x-opencode-session.
      const sessionId = options.sessionId ?? "ses_lifeos";
      return createOpenAICompatible({
        name: AI_PROVIDER_META[provider].wire,
        baseURL: opencodeBaseUrl(AI_PROVIDER_META[provider].wire as "opencode" | "opencode-go"),
        apiKey,
        headers: { [OPENCODE_SESSION_HEADER]: sessionId },
      })(modelId);
    }
    case "compatible": {
      const baseUrl = options.baseUrl ?? env.AI_COMPATIBLE_BASE_URL;
      if (!baseUrl) throw new Error("AI_COMPATIBLE_BASE_URL is not set");
      const shape: AiWireShape = options.shape ?? "openai";
      if (shape === "anthropic") {
        // Anthropic SDK appends `/messages` to this base URL.
        return createAnthropic({ apiKey, baseURL: baseUrl })(modelId);
      }
      // OpenAI-compatible SDK appends `/chat/completions` to this base URL.
      return createOpenAICompatible({ name: "compatible", baseURL: baseUrl, apiKey })(modelId);
    }
  }
}

/** The provider we would talk to, given prefs, a platform key or the operator default. */
function pickProvider(prefs: AiPrefs): AiProvider | null {
  if (isProvider(prefs.provider)) return prefs.provider;
  if (isProvider(env.AI_DEFAULT_PROVIDER)) return env.AI_DEFAULT_PROVIDER;
  return (
    (Object.keys(AI_PROVIDER_META) as AiProvider[]).find(
      (provider) => platformKey(provider) !== undefined,
    ) ?? null
  );
}

export async function resolveModel(userId: string, prefs: AiPrefs): Promise<ResolvedModel | null> {
  const provider = pickProvider(prefs);
  if (provider) {
    const credential = await getDecryptedCredential(userId, provider);
    const key = credential?.key ?? platformKey(provider);
    const modelId = prefs.model ?? credential?.model ?? env.AI_DEFAULT_MODEL;
    if (key && modelId) {
      const source: ModelSource = credential ? "byo" : "platform";
      const options: BuildOptions = { zdr: prefs.commandCodeZdr };

      if (provider === "commandcode") {
        const fromCatalog =
          prefs.modelShape && prefs.modelShape.model === modelId
            ? prefs.modelShape.shape
            : credential?.model === modelId
              ? credential.apiShape
              : null;
        if (fromCatalog) options.shape = fromCatalog;
      }

      if (provider === "compatible") {
        if (credential?.baseUrl) {
          const safe = safeProviderBaseUrl(credential.baseUrl, aiAllowPrivateProviderUrls);
          if (!safe) return null;
          options.baseUrl = safe;
        }
        if (credential?.apiShape) options.shape = credential.apiShape;
      }

      if (provider === "opencode" || provider === "opencode-go") {
        options.sessionId = opencodeSessionId(userId);
      }

      return {
        model: buildModel(provider, key, modelId, options),
        provider,
        modelId,
        source,
      };
    }
  }

  if (aiScripted) {
    return {
      model: scriptedModel(),
      provider: "lifeos-scripted",
      modelId: "scripted",
      source: "scripted",
    };
  }
  return null;
}
