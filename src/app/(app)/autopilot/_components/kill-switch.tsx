"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { setKillSwitchAction } from "@/server/autopilot/ui-actions";

export function KillSwitch({ paused, globalKill }: { paused: boolean; globalKill: boolean }) {
  const router = useRouter();
  const t = useTranslations("Pages.Autopilot");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const toggle = async () => {
    setBusy(true);
    setError("");
    const result = await setKillSwitchAction({ paused: !paused });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-2" data-slot="kill-switch-panel">
      <p className="font-mono text-xs" role="status">
        {globalKill ? t("globalPaused") : paused ? t("paused") : t("running")}
      </p>
      <p className="font-mono text-[10px] text-muted-foreground">{t("killSwitchHint")}</p>
      <div>
        <Button
          type="button"
          data-slot="kill-switch"
          variant={paused ? "default" : "outline"}
          disabled={busy || globalKill}
          onClick={() => void toggle()}
        >
          {busy ? "…" : paused ? t("resume") : t("pause")}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="font-mono text-[10px] text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
