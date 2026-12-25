import { env } from "@/env";
import { verifyState } from "@/server/autopilot/state";
import { getServerSession } from "@/server/auth/session";
import { saveGmailConnection } from "@/server/gmail/connections";
import { exchangeGmailCode, fetchGmailProfile, gmailOAuthReady } from "@/server/gmail/oauth";

function appUrl(path: string): URL {
  const origin = env.NEXT_PUBLIC_APP_URL ?? env.BETTER_AUTH_URL ?? "http://localhost:3000";
  return new URL(path, origin);
}

/** OAuth callback (ADR-148): verifies the signed state + session, stores encrypted tokens, redirects. */
export async function GET(request: Request): Promise<Response> {
  if (!gmailOAuthReady()) return Response.json({ error: "not configured" }, { status: 404 });
  const url = new URL(request.url);
  const state = verifyState(url.searchParams.get("state"), "gmail");
  if (!state) return Response.redirect(appUrl("/autopilot?gmail=invalid_state"), 302);

  const session = await getServerSession();
  if (!session || session.user.id !== state.userId) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const code = url.searchParams.get("code");
  if (!code) {
    const error = url.searchParams.get("error") ?? "missing_code";
    return Response.redirect(appUrl(`/autopilot?gmail=${encodeURIComponent(error)}`), 302);
  }

  try {
    // The signed state records whether this flow explicitly requested label write-back; the
    // connection stores the scopes Google actually granted (ADR-157).
    const labelWriteBack = state.data?.scopeMode === "labels";
    const tokens = await exchangeGmailCode(code, { labelWriteBack });
    const profile = await fetchGmailProfile(tokens.accessToken);
    await saveGmailConnection(session.user.id, {
      email: profile.email,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
      scopes: tokens.scopes,
    });
    return Response.redirect(appUrl("/autopilot?gmail=connected"), 302);
  } catch {
    return Response.redirect(appUrl("/autopilot?gmail=error"), 302);
  }
}
