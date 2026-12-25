"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { controlField } from "@/components/tui/controls";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { SocialPostAdminView } from "@/server/autopilot/dashboard";
import type { SocialAccountView } from "@/server/social/accounts";
import {
  cancelSocialPostAction,
  createSocialPostAction,
  scheduleSocialPostAction,
  undoSocialPostAction,
} from "@/server/autopilot/ui-actions";

function PostRow({ post }: { post: SocialPostAdminView }) {
  const router = useRouter();
  const t = useTranslations("Pages.Autopilot");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [when, setWhen] = useState("");

  const run = async (call: () => Promise<{ ok: boolean; message?: string }>) => {
    setBusy(true);
    setError("");
    const result = await call();
    setBusy(false);
    if (!result.ok) {
      setError(result.message ?? "something went wrong");
      return;
    }
    router.refresh();
  };

  return (
    <li
      data-slot="social-post"
      className="flex flex-col gap-1 border border-border px-2 py-2 font-mono text-[10px]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-primary">{post.provider}</span>
        <span>{post.handle}</span>
        <span className="text-muted-foreground">{post.status}</span>
        {post.templateKey ? <span>#{post.templateKey}</span> : null}
        <time className="ml-auto text-muted-foreground tabular-nums">
          {post.scheduledFor ? post.scheduledFor.slice(0, 16).replace("T", " ") : ""}
        </time>
      </div>
      <p className="font-mono text-xs break-words whitespace-pre-wrap">{post.body}</p>
      {post.error ? <p className="text-destructive">{post.error}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {post.status === "draft" ? (
          <>
            <Label htmlFor={`schedule-${post.id}`} className="sr-only">
              {t("scheduleFor")}
            </Label>
            <input
              id={`schedule-${post.id}`}
              type="datetime-local"
              value={when}
              onChange={(event) => setWhen(event.target.value)}
              className={controlField}
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy || !when}
              onClick={() =>
                void run(() =>
                  scheduleSocialPostAction({
                    id: post.id,
                    scheduledFor: new Date(when).toISOString(),
                  }),
                )
              }
            >
              {t("schedule")}
            </Button>
          </>
        ) : null}
        {post.status === "draft" || post.status === "scheduled" ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => void run(() => cancelSocialPostAction({ id: post.id }))}
          >
            {t("cancel")}
          </Button>
        ) : null}
        {post.undoAvailable ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void run(() => undoSocialPostAction({ id: post.id }))}
          >
            {t("undo")}
          </Button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </li>
  );
}

export function SocialPanel({
  accounts,
  posts,
}: {
  accounts: SocialAccountView[];
  posts: SocialPostAdminView[];
}) {
  const router = useRouter();
  const t = useTranslations("Pages.Autopilot");
  const active = accounts.filter((account) => account.active);
  const [accountId, setAccountId] = useState(active[0]?.id ?? "");
  const [body, setBody] = useState("");
  const [templateKey, setTemplateKey] = useState("");
  const [scheduledFor, setScheduledFor] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const submit = async () => {
    setBusy(true);
    setStatus("");
    setError("");
    const result = await createSocialPostAction({
      accountId,
      body,
      ...(templateKey.trim() ? { templateKey: templateKey.trim() } : {}),
      ...(scheduledFor ? { scheduledFor: new Date(scheduledFor).toISOString() } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setBody("");
    setScheduledFor("");
    setStatus(result.data.status);
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-4" data-slot="social-panel">
      {active.length > 0 ? (
        <form
          method="post"
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor="social-account">{t("account")}</Label>
              <select
                id="social-account"
                value={accountId}
                onChange={(event) => setAccountId(event.target.value)}
                className={controlField}
              >
                {active.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.provider} · {account.handle}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="social-template">{t("template")}</Label>
              <input
                id="social-template"
                value={templateKey}
                onChange={(event) => setTemplateKey(event.target.value)}
                className={controlField}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="social-schedule">{t("scheduleFor")}</Label>
              <input
                id="social-schedule"
                type="datetime-local"
                value={scheduledFor}
                onChange={(event) => setScheduledFor(event.target.value)}
                className={controlField}
              />
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="social-body">{t("body")}</Label>
            <textarea
              id="social-body"
              rows={3}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              className={controlField}
              required
            />
            <p className="font-mono text-[10px] text-muted-foreground">{t("templateHint")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={busy || !accountId}>
              {busy ? "…" : scheduledFor ? t("createPost") : t("saveDraft")}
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
      ) : (
        <p className="font-mono text-xs text-muted-foreground">{t("socialAccountsEmpty")}</p>
      )}

      {posts.length === 0 ? (
        <p className="font-mono text-xs text-muted-foreground">{t("postsEmpty")}</p>
      ) : (
        <ul className="flex flex-col gap-2" data-slot="social-posts">
          {posts.map((post) => (
            <PostRow key={post.id} post={post} />
          ))}
        </ul>
      )}
    </div>
  );
}
