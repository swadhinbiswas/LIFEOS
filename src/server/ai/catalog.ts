import type { AiProvider, AiWireShape } from "@/config/ai-providers";

import { fetchCommandCodeModels, shapeFor } from "./commandcode";
import { fetchOpenCodeModels } from "./opencode";

/**
 * Live provider model catalogs (ADR-154/155). Only providers that publish an official model list
 * can be loaded here: Command Code, OpenCode, OpenCode Go and custom compatible endpoints.
 * Every failure returns an empty list; the caller leaves the model field free-text.
 */

export interface ProviderModel {
  id: string;
  label?: string;
  /** Wire shape when the provider serves multiple wire shapes (Command Code). */
  shape?: AiWireShape;
}

export interface CatalogInput {
  provider: AiProvider;
  apiKey?: string | null;
  baseUrl?: string | null;
  apiShape?: AiWireShape | null;
}

const TIMEOUT_MS = 8_000;

async function fetchJson(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<unknown | null> {
  try {
    const response = await fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

interface ModelListRow {
  id?: unknown;
  name?: unknown;
  display_name?: unknown;
}

function parseModelList(body: unknown): ProviderModel[] {
  const rows = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) return [];
  return (rows as ModelListRow[])
    .filter((row) => typeof row.id === "string" && row.id.length > 0)
    .map((row) => {
      const id = row.id as string;
      const label =
        typeof row.display_name === "string" && row.display_name.length > 0
          ? row.display_name
          : typeof row.name === "string" && row.name.length > 0
            ? row.name
            : undefined;
      return label ? { id, label } : { id };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function fetchProviderCatalog(
  input: CatalogInput,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderModel[]> {
  const { provider, apiKey } = input;

  if (provider === "commandcode") {
    if (!apiKey) return [];
    const catalog = await fetchCommandCodeModels(apiKey, fetchImpl);
    return catalog
      .map((model) => ({ id: model.id, shape: shapeFor(model.id, catalog).shape }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  if (provider === "opencode" || provider === "opencode-go") {
    const models = await fetchOpenCodeModels(provider, apiKey ?? undefined, fetchImpl);
    return models.map((model) => ({ id: model.id, label: model.label }));
  }

  if (provider === "compatible") {
    const baseUrl = input.baseUrl?.trim().replace(/\/+$/u, "");
    if (!baseUrl) return [];
    const shape: AiWireShape = input.apiShape ?? "openai";
    const headers: Record<string, string> = { accept: "application/json" };
    if (shape === "anthropic") {
      if (apiKey) headers["x-api-key"] = apiKey;
      headers["anthropic-version"] = "2023-06-01";
    } else if (apiKey) {
      headers.authorization = `Bearer ${apiKey}`;
    }
    const body = await fetchJson(`${baseUrl}/models`, { headers }, fetchImpl);
    return parseModelList(body);
  }

  return [];
}
