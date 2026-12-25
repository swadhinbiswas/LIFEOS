import { expect, test } from "@playwright/test";

import { createVerifiedUser, signIn, uniqueEmail } from "./helpers";

/**
 * `/autopilot` dashboard (ADR-151): the kill switch persists, Telegram link codes can be
 * generated (mock outbox when no bot token), and allowlist settings survive a reload.
 */
test("autopilot: kill switch, Telegram link code and policy settings", async ({ page }) => {
  test.setTimeout(90_000);
  const email = uniqueEmail("autopilot");
  await createVerifiedUser(page, email);
  await signIn(page, email);

  await page.goto("/autopilot");
  await expect(page.getByRole("heading", { name: "Autopilot", level: 1 })).toBeVisible();
  await expect(page.getByText("Nothing is waiting for approval.")).toBeVisible();

  const killPanel = page.locator('[data-slot="kill-switch-panel"]');
  await expect(killPanel.getByRole("status")).toHaveText("Running");
  await killPanel.getByRole("button", { name: "Pause autopilot" }).click();
  await expect(killPanel.getByRole("status")).toHaveText("Paused");
  await page.reload();
  await expect(killPanel.getByRole("status")).toHaveText("Paused");
  await killPanel.getByRole("button", { name: "Resume autopilot" }).click();
  await expect(killPanel.getByRole("status")).toHaveText("Running");

  // Telegram: no bot token in the test env, so generating a code still works and shows the code.
  await page.getByRole("button", { name: "Generate link code" }).click();
  await expect(page.locator('[data-slot="telegram-link-code"]')).toHaveText(/^[0-9A-F]{12}$/u);
  await expect(page.getByText("Bot token is not configured")).toBeVisible();

  // Gmail: OAuth is not configured in the test env, so the honest status is shown (no dead button).
  await expect(page.getByText("Gmail OAuth is not configured on this server.")).toBeVisible();

  // Policy settings: allowlist recipients, opt into AI narration, persist across reload.
  const recipients = page.locator("#autopilot-recipients");
  await recipients.fill("boss@example.test\nclient@example.test");
  const narration = page.getByRole("checkbox", { name: "AI narration for briefs" });
  await expect(narration).toHaveAttribute("aria-checked", "false");
  await narration.click();
  await expect(narration).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.reload();
  await expect(page.locator("#autopilot-recipients")).toHaveValue(
    "boss@example.test\nclient@example.test",
  );
  await expect(page.getByRole("checkbox", { name: "AI narration for briefs" })).toHaveAttribute(
    "aria-checked",
    "true",
  );

  // No social accounts connected shows the honest empty state instead of a dead composer.
  await expect(page.getByText("No social accounts connected.").first()).toBeVisible();
  await expect(page.getByText("No failures recorded.")).toBeVisible();
});
