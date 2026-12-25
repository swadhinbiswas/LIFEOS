import { assertDeliverableUrl, assertDeliverableUrlShape } from "@/server/webhooks/ssrf";

/**
 * User-supplied custom provider endpoints (ADR-155). A base URL saved by a user is an SSRF
 * surface just like an outgoing webhook (ADR-135), so it goes through the same guard: http/https
 * only, no embedded credentials or query/fragment, DNS resolved and private/loopback/link-local/
 * metadata addresses refused unless the operator explicitly opted in for local endpoints.
 */

export function normalizeProviderBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.replace(/\/+$/u, "");
}

export interface ValidateBaseUrlOptions {
  allowPrivate?: boolean;
  resolver?: (
    hostname: string,
    options: { all: true },
  ) => Promise<{ address: string; family: number }[]>;
}

/** Full save-time validation (shape + DNS). Throws a user-fixable Error. Returns normalized URL. */
export async function validateProviderBaseUrl(
  raw: string,
  options: ValidateBaseUrlOptions = {},
): Promise<string> {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Base URL is required.");
  if (trimmed.length > 500) throw new Error("Base URL is too long.");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("That is not a valid URL.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Base URLs must use http or https.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Base URLs must not embed credentials.");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("Base URLs must not include a query string or fragment.");
  }
  try {
    await assertDeliverableUrl(trimmed, {
      allowPrivate: options.allowPrivate ?? false,
      ...(options.resolver ? { resolver: options.resolver } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Base URL is not allowed.";
    throw new Error(message.replace(/^Webhook URLs/u, "Provider base URLs"));
  }
  return normalizeProviderBaseUrl(trimmed);
}

/**
 * Synchronous defensive check used right before building a stored model. Returns the normalized
 * URL or null when it is not a permissible base URL (DNS is checked at save time; this catches
 * tampered rows or an operator turning the private opt-out off later).
 */
export function safeProviderBaseUrl(
  raw: string | null | undefined,
  allowPrivate: boolean,
): string | null {
  if (!raw) return null;
  const normalized = normalizeProviderBaseUrl(raw);
  try {
    const url = assertDeliverableUrlShape(normalized, { allowPrivate });
    if (url.search || url.hash) return null;
    return normalizeProviderBaseUrl(url.toString());
  } catch {
    return null;
  }
}
