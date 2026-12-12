import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

async function openWelcome(page: Page, query = "") {
  await page.goto(`/tests/welcome-entry.fixture.html${query}`);
  await expect(page.getByRole("heading", { name: "Welcome to Harness" })).toBeVisible();
}

async function capture(page: Page, name: string) {
  const directory = process.env.WELCOME_NEXT_EVIDENCE;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${name}.png`), animations: "disabled" });
}

test("Welcome temporary conversation uses Scratch instead of a saved project", async ({ page }) => {
  await openWelcome(page);
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await capture(page, "temporary-workspace");
  await expect(page.getByRole("status", { name: "Opened actions" })).toContainText("Draft: scratch; folders: /work/scratch");
});

test("Welcome provider discovery preserves keyboard focus on its setup action", async ({ page }) => {
  await openWelcome(page, "?pending-models");
  const providers = page.getByRole("button", { name: "Model providers", exact: true });
  await providers.focus();
  await page.evaluate(() => (window as any).welcomeAudit.finishDiscovery());
  await expect(page.locator(".welcome-start-action").first()).toHaveText("Model providers");
  await capture(page, "provider-discovery-focus");
  await expect(providers).toBeFocused();
  await providers.press("Enter");
  await expect(page.getByRole("status", { name: "Opened actions" })).toContainText("Model providers opened");
});

test("Welcome exposes the full folders when recent workspace paths have the same suffix", async ({ page }) => {
  await page.setViewportSize({ width: 850, height: 820 });
  await openWelcome(page);
  const rows = page.locator(".welcome-recent-open");
  await rows.nth(1).hover();
  await capture(page, "full-workspace-folders");
  await expect(rows.nth(1)).toHaveAttribute("title", /\/srv\/team-two\/apps\/client[\s\S]*\/srv\/team-two\/shared/);
  await expect(rows.nth(1)).toHaveAccessibleName(/\/srv\/team-two\/apps\/client/);
});

test("Welcome identifies the Harness for a remote workspace with the same name and folders", async ({ page }) => {
  await openWelcome(page);
  const remote = page.locator(".welcome-recent-item").nth(2);
  await capture(page, "remote-workspace-host");
  await expect(remote).toContainText("Release server");
  await expect(remote.locator(".welcome-recent-open")).toHaveAccessibleName(/Release server/);
});

test("Welcome reports a failed Scratch setup without opening a project conversation", async ({ page }) => {
  await openWelcome(page, "?scratch-error");
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Scratch workspace is unavailable");
  await expect(page.getByRole("status", { name: "Opened actions" })).toHaveText("No action opened");
});

test("Welcome uses the workspace command without a Conversations sidebar", async ({ page }) => {
  await openWelcome(page, "?commands-only");
  await page.getByRole("button", { name: "Create workspace", exact: true }).click();
  await expect(page.getByRole("status", { name: "Opened actions" })).toHaveText("Create workspace opened");
});

test("Welcome hides provider setup when Settings is unavailable", async ({ page }) => {
  await openWelcome(page, "?without-settings");
  await expect(page.getByRole("button", { name: "Model providers", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New conversation", exact: true })).toBeEnabled();
});
