import { getServerSession } from "@/server/auth/session";
import { isSocialProvider } from "@/server/social/providers";
import { buildSocialAuthUrl, socialProviderConfigured } from "@/server/social/oauth";

/** Start X/LinkedIn OAuth (ADR-150). Hidden (404) when that provider is not configured. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ provider: string }> },
): Promise<Response> {
  const { provider } = await params;
  if (!isSocialProvider(provider) || !socialProviderConfigured(provider)) {
    return Response.json({ error: "not configured" }, { status: 404 });
  }
  const session = await getServerSession();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });
  const url = buildSocialAuthUrl(provider, session.user.id);
  if (!url) return Response.json({ error: "not configured" }, { status: 404 });
  return Response.redirect(url, 302);
}
