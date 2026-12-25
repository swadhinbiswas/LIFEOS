import { getServerSession } from "@/server/auth/session";
import { buildGmailAuthUrl, gmailOAuthReady } from "@/server/gmail/oauth";

/** Start Gmail OAuth (ADR-148) — session-protected; hidden/404 when the OAuth app is not configured. */
export async function GET(): Promise<Response> {
  if (!gmailOAuthReady()) return Response.json({ error: "not configured" }, { status: 404 });
  const session = await getServerSession();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });
  const url = buildGmailAuthUrl(session.user.id);
  if (!url) return Response.json({ error: "not configured" }, { status: 404 });
  return Response.redirect(url, 302);
}
