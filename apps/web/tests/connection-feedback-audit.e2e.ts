import { test, expect, evidence, mount, invoke } from "./auth-connection-audit-support.ts";

test("connection details explains a remote harness failure", async ({ page, preview }) => {
  await mount(page, preview, "connection");
  await invoke(page, "failHarness");
  await page.getByRole("button", { name: "Harness connection", exact: true }).click();
  await evidence(page, "remote-harness-error");
  await expect(page.getByText("Permission denied (publickey).", { exact: true })).toBeVisible();
});

test("connection changes expose the current phase to assistive technology", async ({ page, preview }) => {
  await mount(page, preview, "connection");
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await evidence(page, "connection-announcement");
  await expect(page.getByRole("button", { name: "Harness connection", exact: true })).toHaveAttribute("aria-description", "Offline");
  await expect(page.locator('[aria-live="polite"]').filter({ hasText: "Offline" })).toHaveCount(1);
});
