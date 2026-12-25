/**
 * Pure AI provider registry (ADR-154/155). Client-safe: no env access, no server imports.
 *
 * Adding a provider starts with one entry here (id, label, wire family, platform-key env names,
 * catalog capability). `providers.ts` derives platform keys and model construction from this
 * metadata; the settings form derives dropdown labels and controls from it too.
 */

export const AI_PROVIDERS = [
  "openai",
  "anthropic",
  "google",
  "openrouter",
  /** Command Code Provider API (ADR-134): OpenAI- or Anthropic-shaped per model catalog. */
  "commandcode",
  /** OpenCode Console pay-as-you-go inference endpoint (ADR-154). */
  "opencode",
  /** OpenCode Go subscription inference endpoint (ADR-154). */
  "opencode-go",
  /** Any operator- or user-supplied OpenAI/Anthropic-compatible endpoint (ADR-155). */
  "compatible",
] as const;

export type AiProvider = (typeof AI_PROVIDERS)[number];

export type AiWireFamily =
  | "openai"
  | "anthropic"
  | "google"
  | "openrouter"
  | "commandcode"
  | "opencode"
  | "opencode-go"
  | "compatible";

export type AiWireShape = "openai" | "anthropic";

export type ProviderCatalogKind = "commandcode" | "opencode" | "opencode-go" | "compatible";

export interface AiProviderMeta {
  id: AiProvider;
  /** Proper provider name — shown as-is (brand names are not translated). */
  label: string;
  /** How `buildModel` speaks to this provider. */
  wire: AiWireFamily;
  /** Environment variables checked for a platform key, in priority order. */
  envKeys: readonly string[];
  /** Which live model catalog the settings page can load, if any. */
  catalog: ProviderCatalogKind | null;
  /** True when the user can save a custom base URL + wire shape on the credential. */
  customEndpoint: boolean;
}

export const AI_PROVIDER_META: Record<AiProvider, AiProviderMeta> = {
  openai: {
    id: "openai",
    label: "OpenAI",
    wire: "openai",
    envKeys: ["OPENAI_API_KEY"],
    catalog: null,
    customEndpoint: false,
  },
  anthropic: {
    id: "anthropic",
    label: "Anthropic",
    wire: "anthropic",
    envKeys: ["ANTHROPIC_API_KEY"],
    catalog: null,
    customEndpoint: false,
  },
  google: {
    id: "google",
    label: "Google",
    wire: "google",
    envKeys: ["GOOGLE_GENERATIVE_AI_API_KEY"],
    catalog: null,
    customEndpoint: false,
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    wire: "openrouter",
    envKeys: ["OPENROUTER_API_KEY"],
    catalog: null,
    customEndpoint: false,
  },
  commandcode: {
    id: "commandcode",
    label: "Command Code",
    wire: "commandcode",
    envKeys: ["COMMANDCODE_API_KEY"],
    catalog: "commandcode",
    customEndpoint: false,
  },
  opencode: {
    id: "opencode",
    label: "OpenCode",
    wire: "opencode",
    envKeys: ["OPENCODE_API_KEY"],
    catalog: "opencode",
    customEndpoint: false,
  },
  "opencode-go": {
    id: "opencode-go",
    label: "OpenCode Go",
    wire: "opencode-go",
    // Docs: the same workspace key works for pay-as-you-go and Go; a dedicated Go variable wins.
    envKeys: ["OPENCODE_GO_API_KEY", "OPENCODE_API_KEY"],
    catalog: "opencode-go",
    customEndpoint: false,
  },
  compatible: {
    id: "compatible",
    label: "Ollama / custom endpoint",
    wire: "compatible",
    envKeys: ["AI_COMPATIBLE_API_KEY"],
    catalog: "compatible",
    customEndpoint: true,
  },
};

export function isAiProvider(value: string | null | undefined): value is AiProvider {
  return (
    value !== null && value !== undefined && (AI_PROVIDERS as readonly string[]).includes(value)
  );
}

export function isProviderCatalogKind(value: string): value is ProviderCatalogKind {
  return (
    value === "commandcode" ||
    value === "opencode" ||
    value === "opencode-go" ||
    value === "compatible"
  );
}
