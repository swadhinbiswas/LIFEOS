import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { Panel } from "@/components/tui/panel";
import { PageHeader } from "@/components/tui/page-header";
import { getServerSession } from "@/server/auth/session";
import { getAutopilotDashboard } from "@/server/autopilot/dashboard";

import { ApprovalQueue } from "./_components/approval-queue";
import { ConnectionsPanel } from "./_components/connections-panel";
import { KillSwitch } from "./_components/kill-switch";
import { AutopilotSettingsForm } from "./_components/settings-form";
import { SocialPanel } from "./_components/social-panel";

import { pageMetadata } from "@/lib/page-metadata";

export async function generateMetadata() {
  return pageMetadata("Pages.Autopilot", "title");
}

/**
 * `/autopilot` (ADR-151): the always-on agent's control room — kill switch, approval queue,
 * activity, errors, AI usage/cost, connections, social drafts/schedules and policy settings.
 */
export default async function AutopilotPage() {
  const session = await getServerSession();
  if (!session) redirect("/sign-in");

  const t = await getTranslations("Pages.Autopilot");
  const data = await getAutopilotDashboard(session.user.id);
  const today = data.usage.today;
  const month = data.usage.month;

  return (
    <>
      <PageHeader
        title={t("title")}
        count={data.approvalQueue.length}
        countLabel={t("queueTitle")}
      />
      <p className="mb-4 max-w-3xl font-mono text-[10px] text-muted-foreground">{t("intro")}</p>

      <div className="grid max-w-5xl gap-4" data-slot="autopilot-dashboard">
        <div className="grid gap-4 md:grid-cols-2">
          <Panel title={t("killSwitchTitle")} hint={data.paused ? t("paused") : t("running")}>
            <KillSwitch paused={data.paused} globalKill={data.globalKillSwitch} />
          </Panel>

          <Panel title={t("costTitle")} hint={`${today.runs} ${t("costRuns")}`}>
            <div className="flex flex-col gap-1 font-mono text-[10px]">
              <p>
                <span className="text-muted-foreground">{t("costToday")}:</span> {today.runs}{" "}
                {t("costRuns")} · {today.inputTokens + today.outputTokens} {t("costTokens")} ·{" "}
                {today.costMicros} {t("costMicros")}
              </p>
              <p>
                <span className="text-muted-foreground">{t("costMonth")}:</span> {month.runs}{" "}
                {t("costRuns")} · {month.inputTokens + month.outputTokens} {t("costTokens")} ·{" "}
                {month.costMicros} {t("costMicros")}
              </p>
              <p>
                <span className="text-muted-foreground">{t("costDailyLimit")}:</span>{" "}
                {data.usage.dailyLimits.runs} {t("costRuns")} · {data.usage.dailyLimits.costMicros}{" "}
                {t("costMicros")}
              </p>
              <p>
                {t("policyUsage", {
                  sends: data.usage.policyUsage.sendsToday,
                  publishes: data.usage.policyUsage.publishesToday,
                })}
              </p>
            </div>
          </Panel>
        </div>

        <Panel title={t("queueTitle")} hint={`${data.approvalQueue.length}`}>
          <ApprovalQueue actions={data.approvalQueue} />
        </Panel>

        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title={t("activityTitle")} hint={`${data.activity.length}`}>
            {data.activity.length === 0 ? (
              <p className="font-mono text-xs text-muted-foreground">{t("activityEmpty")}</p>
            ) : (
              <ul className="flex flex-col gap-1" data-slot="autopilot-activity">
                {data.activity.slice(0, 20).map((row) => (
                  <li
                    key={row.id}
                    className="flex flex-wrap items-center gap-2 border border-border px-2 py-1 font-mono text-[10px]"
                  >
                    <span className="text-primary">{row.actor}</span>
                    <span className="min-w-0 flex-1 truncate">{row.action}</span>
                    <time className="text-muted-foreground tabular-nums" dateTime={row.at}>
                      {row.at.slice(0, 16).replace("T", " ")}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title={t("errorsTitle")} hint={`${data.errors.length}`}>
            {data.errors.length === 0 ? (
              <p className="font-mono text-xs text-muted-foreground">{t("errorsEmpty")}</p>
            ) : (
              <ul className="flex flex-col gap-1" data-slot="autopilot-errors">
                {data.errors.map((row) => (
                  <li
                    key={row.id}
                    className="flex flex-col gap-0.5 border border-border px-2 py-1 font-mono text-[10px]"
                  >
                    <span className="text-destructive">{row.source}</span>
                    <span className="break-words">{row.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <Panel title={t("connectionsTitle")}>
          <ConnectionsPanel
            gmail={data.gmail}
            telegramConfigured={data.telegramConfigured}
            telegram={data.telegram}
            socialAccounts={data.socialAccounts}
            socialConfigured={data.socialConfigured}
          />
        </Panel>

        <Panel title={t("composerTitle")}>
          <SocialPanel accounts={data.socialAccounts} posts={data.posts} />
        </Panel>

        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title={t("draftsTitle")} hint={`${data.drafts.length}`}>
            {data.drafts.length === 0 ? (
              <p className="font-mono text-xs text-muted-foreground">{t("draftsEmpty")}</p>
            ) : (
              <ul className="flex flex-col gap-1" data-slot="gmail-drafts">
                {data.drafts.map((draft) => (
                  <li
                    key={draft.id}
                    className="flex flex-col gap-0.5 border border-border px-2 py-1 font-mono text-[10px]"
                  >
                    <span className="truncate text-primary">{draft.subject}</span>
                    <span className="truncate text-muted-foreground">
                      {draft.to} · {draft.status}
                      {draft.remote ? " · gmail" : " · local"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title={t("triagedTitle")} hint={`${data.triaged.length}`}>
            {data.triaged.length === 0 ? (
              <p className="font-mono text-xs text-muted-foreground">{t("triagedEmpty")}</p>
            ) : (
              <ul className="flex flex-col gap-1" data-slot="gmail-triaged">
                {data.triaged.map((row) => (
                  <li
                    key={row.id}
                    className="flex flex-col gap-0.5 border border-border px-2 py-1 font-mono text-[10px]"
                  >
                    <span className="flex flex-wrap gap-2">
                      <span className="text-primary">{row.category ?? "unclassified"}</span>
                      <span className="min-w-0 flex-1 truncate">{row.subject}</span>
                    </span>
                    {row.tags.length > 0 ? (
                      <span
                        className="truncate font-mono text-[10px] text-muted-foreground"
                        data-slot="gmail-tags"
                      >
                        {row.tags.join(" · ")}
                      </span>
                    ) : null}
                    <span className="truncate text-muted-foreground">
                      {row.from} · {row.summary}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <Panel title={t("settingsTitle")}>
          <AutopilotSettingsForm settings={data.settings} />
        </Panel>
      </div>
    </>
  );
}
