import { env } from "@/env";
import { jobHandlers } from "@/server/autopilot/handlers";
import { runAutopilotTick } from "@/server/autopilot/scheduler";

/**
 * Autopilot scheduler/worker trigger (ADR-146). Guarded by `CRON_SECRET`: without the secret the
 * route does not exist (404); a wrong bearer is 401. The tick is idempotent, so an external cron
 * and the Docker worker can both call it safely.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  if (!env.CRON_SECRET) return new Response(null, { status: 404 });
  if (request.headers.get("authorization") !== `Bearer ${env.CRON_SECRET}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const tick = await runAutopilotTick({ handlers: jobHandlers(), workerId: "cron" });
  const summary = {
    disabled: tick.disabled,
    scheduled: tick.scheduled,
    processed: tick.results.length,
    succeeded: tick.results.filter((row) => row.status === "succeeded").length,
    retried: tick.results.filter((row) => row.status === "retry").length,
    dead: tick.results.filter((row) => row.status === "dead").length,
    cancelled: tick.results.filter((row) => row.status === "cancelled").length,
  };
  return Response.json(summary);
}
