import { getServerSession } from "@/server/auth/session";
import { buildGmailAuthUrl, gmailOAuthReady } from "@/server/gmail/oauth";

/** Start Gmail OAuth (ADR-148/157) — session-protected; hidden/404 when unconfigured. */
export async function GET(request: Request): Promise<Response> {
  if (!gmailOAuthReady()) return Response.json({ error: "not configured" }, { status: 404 });
  const session = await getServerSession();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });
  // `?labels=1` is the explicit opt-in for the broader `gmail.modify` scope (ADR-157).
  const labelWriteBack = new URL(request.url).searchParams.get("labels") === "1";
  const url = buildGmailAuthUrl(session.user.id, { labelWriteBack });
  if (!url) return Response.json({ error: "not configured" }, { status: 404 });
  return Response.redirect(url, 302);
}
