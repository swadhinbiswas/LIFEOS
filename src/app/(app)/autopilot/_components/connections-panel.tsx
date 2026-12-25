"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import type { GmailConnectionView } from "@/server/gmail/connections";
import type { SocialAccountView } from "@/server/social/accounts";
import {
  createTelegramLinkAction,
  disconnectGmailAction,
  disconnectSocialAccountAction,
  runEmailTriageAction,
  syncGmailLabelsAction,
  unlinkTelegramAction,
} from "@/server/autopilot/ui-actions";

interface Props {
  gmail: GmailConnectionView;
  telegramConfigured: boolean;
  telegram: { linked: boolean; username: string | null; linkedAt: string | null } | null;
  socialAccounts: SocialAccountView[];
  socialConfigured: { x: boolean; linkedin: boolean };
}

export function ConnectionsPanel({
  gmail,
  telegramConfigured,
  telegram,
  socialAccounts,
  socialConfigured,
}: Props) {
  const router = useRouter();
  const t = useTranslations("Pages.Autopilot");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [code, setCode] = useState<{
    code: string;
    expiresAt: string;
    deepLink: string | null;
  } | null>(null);

  const run = async (
    call: () => Promise<{ ok: boolean; message?: string; data?: unknown }>,
    done: string,
  ) => {
    setBusy(true);
    setError("");
    setStatus("");
    const result = await call();
    setBusy(false);
    if (!result.ok) {
      setError(result.message ?? "something went wrong");
      return;
    }
    setStatus(done);
    router.refresh();
    return result.data;
  };

  const generateCode = () => {
    void run(async () => {
      const result = await createTelegramLinkAction();
      if (result.ok) setCode(result.data);
      return result;
    }, "");
  };

  const triage = () => {
    let message = "";
    void run(async () => {
      const result = await runEmailTriageAction();
      if (result.ok) {
        const data = result.data;
        message = data.skipped
          ? data.skipped
          : t("gmailTriageDone", {
              processed: data.processed,
              tasks: data.tasksCreated,
              jobs: data.jobUpdates,
              drafts: data.draftsCreated,
            });
      }
      return result;
    }, "").then(() => {
      if (message) setStatus(message);
    });
  };

  const syncLabels = () => {
    let message = "";
    void run(async () => {
      const result = await syncGmailLabelsAction();
      if (result.ok) {
        const data = result.data;
        if (data.skipped) {
          message =
            data.skipped === "labels_off" ? t("gmailLabelsOff") : t("gmailLabelsSyncUnavailable");
        } else if (data.labeled === 0 && data.failures === 0) {
          message = t("gmailLabelsSyncedNone");
        } else {
          message = t("gmailLabelsSynced", {
            labeled: data.labeled,
            eligible: data.eligible,
            failures: data.failures,
            remaining: data.remaining,
          });
        }
      }
      return result;
    }, "").then(() => {
      if (message) setStatus(message);
    });
  };

  const disconnectSocial = (id: string) => {
    void run(() => disconnectSocialAccountAction({ id }), t("socialDisconnect"));
  };

  return (
    <div className="flex flex-col gap-4" data-slot="connections-panel">
      <section className="flex flex-col gap-2" data-slot="connection-telegram">
        <h3 className="font-mono text-xs font-semibold tracking-wider uppercase">
          {t("telegramTitle")}
        </h3>
        {telegram ? (
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className="text-success">{t("telegramLinked")}</span>
            {telegram.username ? <span>@{telegram.username}</span> : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void run(() => unlinkTelegramAction(), t("telegramUnlink"))}
            >
              {t("telegramUnlink")}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="font-mono text-xs text-muted-foreground">{t("telegramNotLinked")}</p>
            <div>
              <Button type="button" size="sm" disabled={busy} onClick={generateCode}>
                {busy ? "…" : t("telegramGenerate")}
              </Button>
            </div>
            {!telegramConfigured ? (
              <p className="font-mono text-[10px] text-muted-foreground">{t("telegramMock")}</p>
            ) : null}
            {code ? (
              <div className="flex flex-col gap-1 border border-border p-2 font-mono text-xs">
                <span>
                  {t("telegramCode")}: <code data-slot="telegram-link-code">{code.code}</code>
                </span>
                <span className="text-[10px] text-muted-foreground">{t("telegramCodeHint")}</span>
                {code.deepLink ? (
                  <a
                    href={code.deepLink}
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary hover:underline"
                  >
                    {t("telegramOpen")}
                  </a>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2" data-slot="connection-gmail">
        <h3 className="font-mono text-xs font-semibold tracking-wider uppercase">
          {t("gmailTitle")}
        </h3>
        {gmail.connected ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
              <span
                className={gmail.status === "needs_reconnect" ? "text-destructive" : "text-success"}
              >
                {gmail.status === "needs_reconnect" ? "needs reconnect" : t("gmailConnected")}
              </span>
              <span>{gmail.email}</span>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={triage}>
                {busy ? "…" : t("gmailTriage")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void run(() => disconnectGmailAction(), t("gmailDisconnect"))}
              >
                {t("gmailDisconnect")}
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
              {gmail.labelWriteBack ? (
                <span className="text-success" data-slot="gmail-labels-on">
                  {t("gmailLabelsOn")}
                </span>
              ) : (
                <>
                  <span className="text-muted-foreground" data-slot="gmail-labels-off">
                    {t("gmailLabelsOff")}
                  </span>
                  {gmail.configured ? (
                    <Button asChild size="xs" variant="outline">
                      <a href="/api/integrations/gmail/connect?labels=1">
                        {t("gmailEnableLabels")}
                      </a>
                    </Button>
                  ) : null}
                </>
              )}
              {gmail.labelWriteBack ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  data-slot="gmail-sync-labels"
                  onClick={() => void syncLabels()}
                >
                  {busy ? "…" : t("gmailSyncLabels")}
                </Button>
              ) : null}
              {gmail.labelWriteBack && gmail.configured ? (
                <Button asChild size="xs" variant="ghost">
                  <a href="/api/integrations/gmail/connect">{t("gmailUseMinimalScopes")}</a>
                </Button>
              ) : null}
            </div>
            <p className="font-mono text-[10px] text-muted-foreground">{t("gmailLabelsHint")}</p>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-mono text-xs text-muted-foreground">{t("gmailDisconnected")}</p>
            {gmail.configured ? (
              <Button asChild size="sm" variant="outline">
                <a href="/api/integrations/gmail/connect">{t("gmailConnect")}</a>
              </Button>
            ) : (
              <p className="font-mono text-[10px] text-muted-foreground">
                {t("gmailNotConfigured")}
              </p>
            )}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2" data-slot="connection-social">
        <h3 className="font-mono text-xs font-semibold tracking-wider uppercase">
          {t("socialTitle")}
        </h3>
        <div className="flex flex-wrap gap-2">
          {(["x", "linkedin"] as const).map((provider) =>
            socialConfigured[provider] ? (
              <Button key={provider} asChild size="sm" variant="outline">
                <a href={`/api/integrations/social/${provider}/connect`}>
                  {t("socialConnect")} {provider === "x" ? "X" : "LinkedIn"}
                </a>
              </Button>
            ) : (
              <p key={provider} className="font-mono text-[10px] text-muted-foreground">
                {provider === "x" ? "X" : "LinkedIn"}: {t("socialNotConfigured")}
              </p>
            ),
          )}
        </div>
        {socialAccounts.length === 0 ? (
          <p className="font-mono text-xs text-muted-foreground">{t("socialAccountsEmpty")}</p>
        ) : (
          <ul className="flex flex-col gap-1" data-slot="social-accounts">
            {socialAccounts.map((account) => (
              <li
                key={account.id}
                className="flex flex-wrap items-center gap-2 border border-border px-2 py-1 font-mono text-[10px]"
              >
                <span className="text-primary">{account.provider}</span>
                <span>{account.handle}</span>
                <code className="text-muted-foreground">{account.id}</code>
                {!account.active ? <span className="text-destructive">inactive</span> : null}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="ml-auto"
                  disabled={busy}
                  onClick={() => disconnectSocial(account.id)}
                >
                  {t("socialDisconnect")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {status ? (
        <p role="status" className="font-mono text-[10px] text-success">
          {status}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="font-mono text-[10px] text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
