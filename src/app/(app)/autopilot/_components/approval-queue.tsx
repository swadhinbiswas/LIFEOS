"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import type { ActionView } from "@/server/autopilot/dashboard";
import {
  approveAutopilotActionAction,
  rejectAutopilotActionAction,
} from "@/server/autopilot/ui-actions";

export function ApprovalQueue({ actions }: { actions: ActionView[] }) {
  const router = useRouter();
  const t = useTranslations("Pages.Autopilot");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");

  if (actions.length === 0) {
    return (
      <p className="font-mono text-xs text-muted-foreground" data-slot="approval-empty">
        {t("queueEmpty")}
      </p>
    );
  }

  const decide = async (id: string, approve: boolean) => {
    setBusyId(id);
    setError("");
    const result = approve
      ? await approveAutopilotActionAction({ id })
      : await rejectAutopilotActionAction({ id });
    setBusyId(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2" data-slot="approval-list">
        {actions.map((action) => (
          <li
            key={action.id}
            data-slot="approval-item"
            className="flex flex-col gap-2 border border-border px-2 py-2"
          >
            <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
              <span className="text-primary">{action.action}</span>
              <span className="text-muted-foreground">{action.source}</span>
              <span className="text-muted-foreground">{action.classification}</span>
              <time
                className="ml-auto text-muted-foreground tabular-nums"
                dateTime={action.createdAt}
              >
                {action.createdAt.slice(0, 16).replace("T", " ")}
              </time>
            </div>
            <p className="font-mono text-xs">{action.summary}</p>
            {action.reason ? (
              <p className="font-mono text-[10px] text-muted-foreground">{action.reason}</p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busyId === action.id}
                onClick={() => void decide(action.id, true)}
              >
                {t("approve")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busyId === action.id}
                onClick={() => void decide(action.id, false)}
              >
                {t("reject")}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className="font-mono text-[10px] text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
