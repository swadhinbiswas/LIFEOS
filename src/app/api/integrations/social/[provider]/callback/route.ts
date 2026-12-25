import { env } from "@/env";
import { verifyState } from "@/server/autopilot/state";
import { getServerSession } from "@/server/auth/session";
import { saveSocialAccount } from "@/server/social/accounts";
import { exchangeSocialCode, socialProviderConfigured } from "@/server/social/oauth";
import { isSocialProvider } from "@/server/social/providers";

function appUrl(path: string): URL {
  const origin = env.NEXT_PUBLIC_APP_URL ?? env.BETTER_AUTH_URL ?? "http://localhost:3000";
  return new URL(path, origin);
}

/** OAuth callback (ADR-150): signed state + session check, encrypted token storage, redirect. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ provider: string }> },
): Promise<Response> {
  const { provider } = await params;
  if (!isSocialProvider(provider) || !socialProviderConfigured(provider)) {
    return Response.json({ error: "not configured" }, { status: 404 });
  }
  const url = new URL(request.url);
  const state = verifyState(url.searchParams.get("state"), provider);
  if (!state) {
    return Response.redirect(appUrl(`/autopilot?social=${provider}-invalid_state`), 302);
  }
  const session = await getServerSession();
  if (!session || session.user.id !== state.userId) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const code = url.searchParams.get("code");
  if (!code) {
    const error = url.searchParams.get("error") ?? "missing_code";
    return Response.redirect(
      appUrl(`/autopilot?social=${provider}-${encodeURIComponent(error)}`),
      302,
    );
  }
  try {
    const identity = await exchangeSocialCode(provider, code, state);
    await saveSocialAccount(session.user.id, {
      provider,
      externalId: identity.externalId,
      handle: identity.handle,
      accessToken: identity.tokens.accessToken,
      refreshToken: identity.tokens.refreshToken,
      expiresAt: identity.tokens.expiresAt,
      scopes: identity.tokens.scopes,
    });
    return Response.redirect(appUrl(`/autopilot?social=${provider}-connected`), 302);
  } catch {
    return Response.redirect(appUrl(`/autopilot?social=${provider}-error`), 302);
  }
}
