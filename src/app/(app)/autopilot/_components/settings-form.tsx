"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { TuiCheckbox } from "@/components/tui/checkbox";
import { controlField } from "@/components/tui/controls";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { AutopilotSettings } from "@/server/autopilot/settings";
import { saveAutopilotSettingsAction } from "@/server/autopilot/ui-actions";

const splitList = (raw: string): string[] =>
  raw
    .split(/[\n,]+/u)
    .map((entry) => entry.trim())
    .filter(Boolean);

const toNumber = (raw: string): number => {
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : 0;
};

const fieldClass = "flex flex-col gap-1";

export function AutopilotSettingsForm({ settings }: { settings: AutopilotSettings }) {
  const router = useRouter();
  const t = useTranslations("Pages.Autopilot");
  const [enabled, setEnabled] = useState(settings.enabled);
  const [morningBriefEnabled, setMorningBriefEnabled] = useState(settings.morningBriefEnabled);
  const [eveningReviewEnabled, setEveningReviewEnabled] = useState(settings.eveningReviewEnabled);
  const [emailTriageEnabled, setEmailTriageEnabled] = useState(settings.emailTriageEnabled);
  const [remindersEnabled, setRemindersEnabled] = useState(settings.remindersEnabled);
  const [socialPublishEnabled, setSocialPublishEnabled] = useState(settings.socialPublishEnabled);
  const [aiDigestNarration, setAiDigestNarration] = useState(settings.aiDigestNarration);
  const [morningBriefTime, setMorningBriefTime] = useState(settings.morningBriefTime);
  const [eveningReviewTime, setEveningReviewTime] = useState(settings.eveningReviewTime);
  const [dailySendCap, setDailySendCap] = useState(String(settings.dailySendCap));
  const [dailyPublishCap, setDailyPublishCap] = useState(String(settings.dailyPublishCap));
  const [undoWindowMinutes, setUndoWindowMinutes] = useState(String(settings.undoWindowMinutes));
  const [dailyAiRuns, setDailyAiRuns] = useState(String(settings.dailyAiRuns));
  const [dailyAiBudgetMicros, setDailyAiBudgetMicros] = useState(
    String(settings.dailyAiBudgetMicros),
  );
  const [allowedRecipients, setAllowedRecipients] = useState(settings.allowedRecipients.join("\n"));
  const [allowedTemplates, setAllowedTemplates] = useState(settings.allowedTemplates.join("\n"));
  const [allowedAccounts, setAllowedAccounts] = useState(settings.allowedAccounts.join("\n"));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const save = async () => {
    setBusy(true);
    setStatus("");
    setError("");
    const result = await saveAutopilotSettingsAction({
      enabled,
      morningBriefEnabled,
      eveningReviewEnabled,
      emailTriageEnabled,
      remindersEnabled,
      socialPublishEnabled,
      aiDigestNarration,
      morningBriefTime,
      eveningReviewTime,
      dailySendCap: toNumber(dailySendCap),
      dailyPublishCap: toNumber(dailyPublishCap),
      undoWindowMinutes: toNumber(undoWindowMinutes),
      dailyAiRuns: toNumber(dailyAiRuns),
      dailyAiBudgetMicros: toNumber(dailyAiBudgetMicros),
      allowedRecipients: splitList(allowedRecipients),
      allowedTemplates: splitList(allowedTemplates),
      allowedAccounts: splitList(allowedAccounts),
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setStatus(t("saved"));
    router.refresh();
  };

  return (
    <form
      method="post"
      className="flex flex-col gap-3"
      data-slot="autopilot-settings-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="font-mono text-[10px] text-muted-foreground">{t("settingsHint")}</p>

      <div className="flex flex-wrap gap-x-4 gap-y-2">
        <TuiCheckbox checked={enabled} onCheckedChange={setEnabled}>
          {t("enabled")}
        </TuiCheckbox>
        <TuiCheckbox checked={morningBriefEnabled} onCheckedChange={setMorningBriefEnabled}>
          {t("morningBrief")}
        </TuiCheckbox>
        <TuiCheckbox checked={eveningReviewEnabled} onCheckedChange={setEveningReviewEnabled}>
          {t("eveningReview")}
        </TuiCheckbox>
        <TuiCheckbox checked={emailTriageEnabled} onCheckedChange={setEmailTriageEnabled}>
          {t("emailTriage")}
        </TuiCheckbox>
        <TuiCheckbox checked={remindersEnabled} onCheckedChange={setRemindersEnabled}>
          {t("reminders")}
        </TuiCheckbox>
        <TuiCheckbox checked={socialPublishEnabled} onCheckedChange={setSocialPublishEnabled}>
          {t("socialPublishing")}
        </TuiCheckbox>
        <TuiCheckbox checked={aiDigestNarration} onCheckedChange={setAiDigestNarration}>
          {t("aiNarration")}
        </TuiCheckbox>
      </div>
      <p className="font-mono text-[10px] text-muted-foreground">{t("aiNarrationHint")}</p>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className={fieldClass}>
          <Label htmlFor="autopilot-morning-time">{t("morningTime")}</Label>
          <input
            id="autopilot-morning-time"
            type="time"
            value={morningBriefTime}
            onChange={(event) => setMorningBriefTime(event.target.value)}
            className={controlField}
            required
          />
        </div>
        <div className={fieldClass}>
          <Label htmlFor="autopilot-evening-time">{t("eveningTime")}</Label>
          <input
            id="autopilot-evening-time"
            type="time"
            value={eveningReviewTime}
            onChange={(event) => setEveningReviewTime(event.target.value)}
            className={controlField}
            required
          />
        </div>
        <div className={fieldClass}>
          <Label htmlFor="autopilot-send-cap">{t("dailySendCap")}</Label>
          <input
            id="autopilot-send-cap"
            type="number"
            min={0}
            max={1000}
            value={dailySendCap}
            onChange={(event) => setDailySendCap(event.target.value)}
            className={controlField}
          />
        </div>
        <div className={fieldClass}>
          <Label htmlFor="autopilot-publish-cap">{t("dailyPublishCap")}</Label>
          <input
            id="autopilot-publish-cap"
            type="number"
            min={0}
            max={1000}
            value={dailyPublishCap}
            onChange={(event) => setDailyPublishCap(event.target.value)}
            className={controlField}
          />
        </div>
        <div className={fieldClass}>
          <Label htmlFor="autopilot-undo">{t("undoWindow")}</Label>
          <input
            id="autopilot-undo"
            type="number"
            min={0}
            max={1440}
            value={undoWindowMinutes}
            onChange={(event) => setUndoWindowMinutes(event.target.value)}
            className={controlField}
          />
        </div>
        <div className={fieldClass}>
          <Label htmlFor="autopilot-ai-runs">{t("dailyAiRuns")}</Label>
          <input
            id="autopilot-ai-runs"
            type="number"
            min={0}
            value={dailyAiRuns}
            onChange={(event) => setDailyAiRuns(event.target.value)}
            className={controlField}
          />
        </div>
        <div className={fieldClass}>
          <Label htmlFor="autopilot-ai-budget">{t("dailyAiBudget")}</Label>
          <input
            id="autopilot-ai-budget"
            type="number"
            min={0}
            value={dailyAiBudgetMicros}
            onChange={(event) => setDailyAiBudgetMicros(event.target.value)}
            className={controlField}
          />
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <div className={fieldClass}>
          <Label htmlFor="autopilot-recipients">{t("allowedRecipients")}</Label>
          <textarea
            id="autopilot-recipients"
            rows={3}
            value={allowedRecipients}
            onChange={(event) => setAllowedRecipients(event.target.value)}
            className={controlField}
          />
        </div>
        <div className={fieldClass}>
          <Label htmlFor="autopilot-templates">{t("allowedTemplates")}</Label>
          <textarea
            id="autopilot-templates"
            rows={3}
            value={allowedTemplates}
            onChange={(event) => setAllowedTemplates(event.target.value)}
            className={controlField}
          />
        </div>
        <div className={fieldClass}>
          <Label htmlFor="autopilot-accounts">{t("allowedAccounts")}</Label>
          <textarea
            id="autopilot-accounts"
            rows={3}
            value={allowedAccounts}
            onChange={(event) => setAllowedAccounts(event.target.value)}
            className={controlField}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? "…" : t("save")}
        </Button>
        {status ? (
          <span role="status" className="font-mono text-[10px] text-success">
            {status}
          </span>
        ) : null}
        {error ? (
          <span role="alert" className="font-mono text-[10px] text-destructive">
            {error}
          </span>
        ) : null}
      </div>
    </form>
  );
}
