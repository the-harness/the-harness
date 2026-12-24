import { expect, test, waitForWorkbench } from "./fixtures.ts";
import { mkdirSync } from "node:fs";

const fixture = "/tests/scm-metadata.fixture.ts";
test.beforeEach(async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
  await page.evaluate(async path => (await import(path)).install(), fixture);
});

async function evidence(page: import("@playwright/test").Page, name: string) {
  if (!process.env.HARNESS_EVIDENCE_DIR) return;
  mkdirSync(process.env.HARNESS_EVIDENCE_DIR, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${process.env.HARNESS_EVIDENCE_DIR}/${name}.png`, animations: "disabled" });
}

test("SCM distinguishes repositories that share a provider label", async ({ page }) => {
  await evidence(page, "scm-repository-names");
  await expect(page.locator(".scm-header").first()).toContainText("core");
  await expect(page.locator(".scm-header").nth(1)).toContainText("tools");
  await expect(page.locator(".scm-input").first()).toHaveAccessibleDescription("/workspace/core");
  await expect(page.locator(".scm-input").nth(1)).toHaveAccessibleDescription("/workspace/tools");
});

test("SCM input focus selects the corresponding repository", async ({ page }) => {
  await page.locator(".scm-input").nth(1).focus();
  await evidence(page, "scm-repository-selection");
  await expect.poll(() => page.evaluate(async path => (await import(path)).snapshot(), fixture)).toMatchObject({ selected: [false, true] });
  await expect(page.locator("footer.statusbar").getByRole("button", { name: "git branch tools-dev", exact: true })).toBeVisible();
});

test("SCM exposes received repository branch commands", async ({ page }) => {
  await evidence(page, "scm-repository-status");
  const command = page.locator("footer.statusbar").getByRole("button", { name: "git branch main*", exact: true });
  await expect(command).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.fonts.check("16px codicon"))).toBe(true);
  await expect(command).toContainText("main*");
  await command.click();
  await expect.poll(() => page.evaluate(async path => (await import(path)).snapshot(), fixture)).toMatchObject({ calls: ["branch"] });
  await command.focus();
  await page.evaluate(async path => (await import(path)).changeBranchTitle(), fixture);
  const updated = page.locator("footer.statusbar").getByRole("button", { name: "git branch updated-main", exact: true });
  await expect(updated).toBeFocused();
});

test("existing SCM collapse identities distinguish typed handles and separator characters", async ({ page }) => {
  await page.evaluate(async path => (await import(path)).installCollidingGroups(), fixture);
  const numeric = page.getByRole("treeitem", { level: 1 }).filter({ hasText: "Numeric changes" });
  const text = page.getByRole("treeitem", { level: 1 }).filter({ hasText: "Text changes" });
  const incoming = page.getByRole("treeitem", { level: 1 }).filter({ hasText: "Incoming changes" });
  const outgoing = page.getByRole("treeitem", { level: 1 }).filter({ hasText: "Outgoing changes" });
  await numeric.click();
  await expect(numeric).toHaveAttribute("aria-expanded", "false");
  await expect(text).toHaveAttribute("aria-expanded", "true");
  await incoming.click();
  await expect(incoming).toHaveAttribute("aria-expanded", "false");
  await expect(outgoing).toHaveAttribute("aria-expanded", "true");
});
