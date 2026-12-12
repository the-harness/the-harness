import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(90_000);
async function capture(page: Page, name: string) {
  const dir = process.env.WEB_UX_NEXT_SESSION_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}.png`, animations: "disabled" });
}
const archive = "/tests/web-ux-next-archive.fixture.html";

test("archived child explains that its archived parent must be restored first", async ({ page }) => {
  await page.goto(archive);
  const child = page.locator(".archived-row").filter({ hasText: "Follow-up discussion" });
  await expect(child).toBeVisible();
  await capture(page, "archive-parent-first");
  await expect(child.getByRole("button", { name: "Restore", exact: true })).toBeDisabled({ timeout: 1000 });
  await expect(child).toContainText("Restore “Design review” first.");
  await page.setViewportSize({ width: 390, height: 700 });
  await capture(page, "archive-parent-first-narrow");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.locator(".archived-row").filter({ hasText: "Design review" }).first().getByRole("button", { name: "Restore", exact: true }).click();
  await expect(child.getByRole("button", { name: "Restore", exact: true })).toBeEnabled();
  await child.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(page.getByText("No archived conversations.", { exact: true })).toBeVisible();
});

test("archive subscription shows loading until the first catalog snapshot arrives", async ({ page }) => {
  await page.goto(`${archive}?loading`);
  await expect(page.getByRole("searchbox")).toBeVisible();
  await capture(page, "archive-loading");
  await expect(page.getByText("Loading archived conversations…", { exact: true })).toBeVisible({ timeout: 1000 });
  await expect(page.getByText("No archived conversations.", { exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).archiveAudit.resolve());
  await expect(page.getByText("Design review", { exact: true })).toBeVisible();
  await expect(page.getByText("Loading archived conversations…", { exact: true })).toHaveCount(0);
});

test("a rejected archive restore reports the error and allows a guarded retry", async ({ page }) => {
  await page.goto(`${archive}?reject`);
  const row = page.locator(".archived-row").filter({ hasText: "Design review" }).first();
  await row.getByRole("button", { name: "Restore", exact: true }).click();
  await page.evaluate(() => (window as any).archiveAudit.rejectCall());
  await page.waitForTimeout(30);
  await capture(page, "archive-restore-error");
  await expect(page.getByRole("alert")).toContainText("Restoration failed: connection lost.", { timeout: 1000 });
  await row.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(row.getByRole("button", { name: "Restoring…", exact: true })).toBeDisabled();
  await expect(row.getByRole("button", { name: "Delete permanently", exact: true })).toBeDisabled();
  const otherAction = page.getByRole("button", { name: "Dismiss notification", exact: true });
  await otherAction.focus();
  await page.evaluate(() => (window as any).archiveAudit.resolveCall());
  await expect(page.getByText("Design review", { exact: true })).toHaveCount(0);
  await expect(otherAction).toBeFocused();
});

test("a rejected permanent archive deletion keeps the row and reports the error", async ({ page }) => {
  await page.goto(`${archive}?reject`);
  const row = page.locator(".archived-row").filter({ hasText: "Design review" }).first();
  await row.getByRole("button", { name: "Delete permanently", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveAttribute("aria-busy", "true");
  await expect(row.getByRole("button", { name: "Restore", exact: true })).toBeDisabled();
  await page.evaluate(() => (window as any).archiveAudit.rejectCall());
  await expect(page.getByRole("alert")).toContainText("Deletion failed: connection lost.");
  await expect(row).toBeVisible();
  await expect(row.getByRole("button", { name: "Delete permanently", exact: true })).toBeEnabled();
});
