import { createHash } from "node:crypto";

/**
 * OpenCode inference endpoints (ADR-154). Verified 2026-12-25 against OpenCode's official docs:
 *
 * - Console pay-as-you-go base: `https://opencode.ai/inference`, OpenAI Chat Completions path
 *   `/openai/v1/chat/completions`.
 * - OpenCode Go base: `https://opencode.ai/inference/go`, same path appended.
 * - Model lists: `/inference/v1/models` and `/inference/go/v1/models` (OpenAI list shape; the key
 *   is optional for the public list and scopes it to the workspace when supplied).
 * - `x-opencode-session` is required by Go and recommended for routing/caching everywhere; LifeOS
 *   sends a stable hash-derived session id that does not expose the raw internal user id.
 *
 * Console translates every paid/Go text model to every documented API, so a single documented
 * OpenAI-compatible endpoint is used at request time rather than guessing a model's native path.
 */

export const OPENCODE_INFERENCE_BASE = "https://opencode.ai/inference";
export const OPENCODE_GO_INFERENCE_BASE = "https://opencode.ai/inference/go";
export const OPENCODE_SESSION_HEADER = "x-opencode-session";
const TIMEOUT_MS = 8_000;

export type OpenCodeProvider = "opencode" | "opencode-go";

/** Base URL passed to the OpenAI-compatible SDK (it appends `/chat/completions`). */
export function opencodeBaseUrl(provider: OpenCodeProvider): string {
  const root = provider === "opencode-go" ? OPENCODE_GO_INFERENCE_BASE : OPENCODE_INFERENCE_BASE;
  return `${root}/openai/v1`;
}

/** Official model list endpoint for the chosen plan. */
export function opencodeModelsUrl(provider: OpenCodeProvider): string {
  const root = provider === "opencode-go" ? OPENCODE_GO_INFERENCE_BASE : OPENCODE_INFERENCE_BASE;
  return `${root}/v1/models`;
}

/** Stable `ses_<hex>` session id derived from the user id without sending the raw id. */
export function opencodeSessionId(userId: string): string {
  const digest = createHash("sha256").update(`lifeos:opencode:${userId}`).digest("hex");
  return `ses_${digest.slice(0, 24)}`;
}

export interface OpenCodeModel {
  id: string;
  label: string;
}

interface OpenCodeModelRow {
  id?: unknown;
  name?: unknown;
  type?: unknown;
}

/**
 * Read the live OpenCode model list. Returns [] on any HTTP/parse/network failure so the settings
 * page degrades to a free-text model box rather than throwing; never sends the key anywhere else.
 */
export async function fetchOpenCodeModels(
  provider: OpenCodeProvider,
  apiKey?: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<OpenCodeModel[]> {
  try {
    const headers: Record<string, string> = { accept: "application/json" };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const response = await fetchImpl(opencodeModelsUrl(provider), {
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return [];
    const body = (await response.json()) as { data?: unknown };
    const rows = Array.isArray(body.data) ? (body.data as OpenCodeModelRow[]) : [];
    return rows
      .filter((row) => typeof row.id === "string" && row.id.length > 0)
      .filter((row) => row.type === undefined || row.type === "chat")
      .map((row) => ({
        id: row.id as string,
        label: typeof row.name === "string" && row.name.length > 0 ? row.name : (row.id as string),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}
