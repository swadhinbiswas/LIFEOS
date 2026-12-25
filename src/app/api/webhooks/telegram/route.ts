import { telegramConfigured } from "@/env";
import { handleTelegramUpdate, verifyTelegramWebhookSecret } from "@/server/telegram";

/**
 * Telegram bot webhook (ADR-149). Hidden (404) when Telegram is not configured; verifies the
 * secret-token header in constant time, then only accepts `/start <code>` and `/stop` — all other
 * message text is ignored as untrusted data.
 */
export async function POST(request: Request): Promise<Response> {
  if (!telegramConfigured) return new Response(null, { status: 404 });
  if (!verifyTelegramWebhookSecret(request.headers.get("x-telegram-bot-api-secret-token"))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const update = await request.json().catch(() => null);
  if (!update) return Response.json({ error: "invalid body" }, { status: 400 });
  const result = await handleTelegramUpdate(update);
  return Response.json({ ok: true, handled: result.handled });
}
