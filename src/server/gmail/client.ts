/**
 * Gmail API transport (ADR-148). Official REST API only, minimum scopes: `gmail.readonly` to read
 * and `gmail.compose` to create drafts. Nothing here can send mail; no send scope is requested.
 */

export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
] as const;

/**
 * ADR-157: applying labels to messages needs `gmail.modify` (there is no narrower message-label
 * scope). It is requested ONLY by the explicit `/connect?labels=1` opt-in flow, never by default.
 */
export const GMAIL_MODIFY_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
export const GMAIL_LABEL_SCOPES = [...GMAIL_SCOPES, GMAIL_MODIFY_SCOPE] as const;

export function hasGmailLabelWriteBack(scopes: readonly string[]): boolean {
  return scopes.includes(GMAIL_MODIFY_SCOPE);
}

export const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const GMAIL_TIMEOUT_MS = 15_000;

export interface GmailMessageData {
  id: string;
  threadId: string;
  from: string;
  fromName: string;
  subject: string;
  snippet: string;
  bodyText: string;
  receivedAt: Date;
  labels: string[];
}

interface RawPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: RawPart[];
  headers?: Array<{ name?: string; value?: string }>;
}

export interface RawGmailMessage {
  id?: string;
  threadId?: string;
  snippet?: string;
  internalDate?: string;
  labelIds?: string[];
  payload?: RawPart;
}

export interface GmailLabel {
  id: string;
  name: string;
}

/** Gmail API failure carrying the HTTP status so callers can recover stale label ids (ADR-160). */
export class GmailApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "GmailApiError";
    this.status = status;
  }
}

export interface GmailTransport {
  listMessageIds(query: string, maxResults: number): Promise<string[]>;
  getMessage(id: string): Promise<GmailMessageData>;
  createDraft(input: {
    to: string;
    subject: string;
    body: string;
    threadId?: string | null;
  }): Promise<{ draftId: string }>;
  /** ADR-157 label write-back is optional and only called when the `gmail.modify` scope exists. */
  listLabels?(): Promise<GmailLabel[]>;
  createLabel?(name: string): Promise<GmailLabel>;
  /** Adds label ids only — never removes INBOX/UNREAD or archives mail. */
  addMessageLabels?(messageId: string, labelIds: string[]): Promise<void>;
}

function decodeBase64Url(data: string): string {
  const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
  try {
    return Buffer.from(normalized, "base64").toString("utf8");
  } catch {
    return "";
  }
}

function header(part: RawPart | undefined, name: string): string {
  const found = part?.headers?.find(
    (entry) => (entry.name ?? "").toLowerCase() === name.toLowerCase(),
  );
  return found?.value ?? "";
}

function parseFrom(raw: string): { from: string; fromName: string } {
  const match = raw.match(/^\s*(.*?)\s*<([^>]+)>\s*$/u);
  if (match) {
    return {
      fromName: (match[1] ?? "").replace(/^"|"$/gu, "").trim(),
      from: (match[2] ?? "").trim(),
    };
  }
  return { from: raw.trim(), fromName: raw.trim() };
}

function extractText(part: RawPart | undefined): string {
  if (!part) return "";
  if (part.mimeType === "text/plain" && part.body?.data) {
    return decodeBase64Url(part.body.data);
  }
  if (part.parts) {
    for (const child of part.parts) {
      const text = extractText(child);
      if (text) return text;
    }
  }
  if (part.mimeType === "text/html" && part.body?.data) {
    return decodeBase64Url(part.body.data)
      .replace(/<style[\s\S]*?<\/style>/giu, " ")
      .replace(/<script[\s\S]*?<\/script>/giu, " ")
      .replace(/<[^>]+>/gu, " ")
      .replace(/&nbsp;/giu, " ")
      .replace(/&amp;/giu, "&")
      .replace(/&lt;/giu, "<")
      .replace(/&gt;/giu, ">")
      .replace(/\s+/gu, " ")
      .trim();
  }
  return part.body?.data ? decodeBase64Url(part.body.data) : "";
}

/** Parse a Gmail `format=full` message into the small shape triage needs. Pure and testable. */
export function parseGmailMessage(raw: RawGmailMessage): GmailMessageData {
  const fromRaw = header(raw.payload, "From");
  const parsedFrom = parseFrom(fromRaw);
  const subject = header(raw.payload, "Subject") || "(no subject)";
  const dateHeader = header(raw.payload, "Date");
  const receivedAt = raw.internalDate
    ? new Date(Number(raw.internalDate))
    : dateHeader
      ? new Date(dateHeader)
      : new Date();
  const body = extractText(raw.payload).slice(0, 20_000).trim();
  return {
    id: raw.id ?? "",
    threadId: raw.threadId ?? "",
    from: parsedFrom.from,
    fromName: parsedFrom.fromName,
    subject,
    snippet: (raw.snippet ?? body.slice(0, 200)).slice(0, 500),
    bodyText: body,
    receivedAt: Number.isNaN(receivedAt.getTime()) ? new Date(0) : receivedAt,
    labels: raw.labelIds ?? [],
  };
}

async function jsonFetch<T>(url: string, init: RequestInit, accessToken: string): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      authorization: `Bearer ${accessToken}`,
      accept: "application/json",
    },
    signal: AbortSignal.timeout(GMAIL_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new GmailApiError(
      `gmail api request failed with status ${response.status}`,
      response.status,
    );
  }
  return (await response.json()) as T;
}

/** Real transport bound to one OAuth access token. */
export function createGmailTransport(accessToken: string): GmailTransport {
  return {
    async listMessageIds(query: string, maxResults: number): Promise<string[]> {
      const url = new URL(`${GMAIL_API_BASE}/messages`);
      url.searchParams.set("q", query);
      url.searchParams.set("maxResults", String(Math.min(Math.max(maxResults, 1), 50)));
      const data = await jsonFetch<{ messages?: Array<{ id?: string }> }>(
        url.toString(),
        { method: "GET" },
        accessToken,
      );
      return (data.messages ?? [])
        .map((message) => message.id)
        .filter((id): id is string => typeof id === "string" && id.length > 0);
    },

    async getMessage(id: string): Promise<GmailMessageData> {
      const url = `${GMAIL_API_BASE}/messages/${encodeURIComponent(id)}?format=full`;
      const raw = await jsonFetch<RawGmailMessage>(url, { method: "GET" }, accessToken);
      return parseGmailMessage(raw);
    },

    async createDraft(input): Promise<{ draftId: string }> {
      const clean = (value: string): string => value.replace(/[\r\n]+/gu, " ").trim();
      const lines = [
        `To: ${clean(input.to)}`,
        `Subject: ${clean(input.subject)}`,
        'Content-Type: text/plain; charset="UTF-8"',
        "MIME-Version: 1.0",
        "",
        input.body,
      ];
      const rawMessage = Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
      const data = await jsonFetch<{ id?: string }>(
        `${GMAIL_API_BASE}/drafts`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            message: {
              raw: rawMessage,
              ...(input.threadId ? { threadId: input.threadId } : {}),
            },
          }),
        },
        accessToken,
      );
      if (!data.id) throw new Error("gmail draft response had no id");
      return { draftId: data.id };
    },

    async listLabels(): Promise<GmailLabel[]> {
      const data = await jsonFetch<{ labels?: Array<{ id?: string; name?: string }> }>(
        `${GMAIL_API_BASE}/labels`,
        { method: "GET" },
        accessToken,
      );
      return (data.labels ?? [])
        .filter(
          (label): label is { id: string; name: string } =>
            typeof label.id === "string" &&
            label.id.length > 0 &&
            typeof label.name === "string" &&
            label.name.length > 0,
        )
        .map((label) => ({ id: label.id, name: label.name }));
    },

    async createLabel(name: string): Promise<GmailLabel> {
      const data = await jsonFetch<{ id?: string; name?: string }>(
        `${GMAIL_API_BASE}/labels`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name,
            labelListVisibility: "labelShow",
            messageListVisibility: "show",
          }),
        },
        accessToken,
      );
      if (!data.id) throw new Error("gmail label create response had no id");
      return { id: data.id, name: data.name ?? name };
    },

    async addMessageLabels(messageId: string, labelIds: string[]): Promise<void> {
      if (labelIds.length === 0) return;
      // addLabelIds only: never removes labels or changes read/archive state.
      await jsonFetch<unknown>(
        `${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}/modify`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ addLabelIds: labelIds }),
        },
        accessToken,
      );
    },
  };
}
