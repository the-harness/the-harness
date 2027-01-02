import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "../../../tests/workbench/component-fixtures.ts";

async function openWelcome(page: Page, query = "") {
  await page.goto(`/tests/mount.html?entry=/tests/welcome-entry.fixture.ts&${query}`);
  await expect(page.getByRole("heading", { name: "Welcome to Harness" })).toBeVisible();
}

async function capture(page: Page, name: string) {
  if (!process.env.WELCOME_DEC09_EVIDENCE) return;
  await mkdir(process.env.WELCOME_DEC09_EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(process.env.WELCOME_DEC09_EVIDENCE, `${name}.png`), animations: "disabled" });
}

async function finishScratch(page: Page) {
  await page.evaluate(async () => {
    (window as any).welcomeAudit.finishScratch();
    await new Promise(requestAnimationFrame);
  });
}

test("Welcome retains the Scratch launcher focus after creation fails", async ({ page }) => {
  await openWelcome(page, "pending-scratch&scratch-error");
  const action = page.getByRole("button", { name: "New conversation", exact: true });
  await action.focus();
  await action.press("Enter");
  await expect(page.getByRole("button", { name: "Starting conversation…", exact: true })).toBeVisible();
  await finishScratch(page);
  await expect(page.getByRole("alert")).toHaveText("Scratch workspace is unavailable");
  await capture(page, "scratch-failure-focus");
  await expect(action).toBeFocused();
});

test("Welcome ignores a Scratch request completed after leaving the page", async ({ page }) => {
  await openWelcome(page, "pending-scratch");
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await page.evaluate(() => (window as any).welcomeAudit.leaveWelcome());
  await expect(page.getByRole("heading", { name: "editor opened" })).toBeVisible();
  await finishScratch(page);
  await expect(page.getByRole("status", { name: "Opened actions" })).toHaveText("No action opened");
});

test("Welcome can choose a project conversation while Scratch is still starting", async ({ page }) => {
  await openWelcome(page, "pending-scratch");
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await page.locator(".welcome-recent-add").nth(1).click();
  await capture(page, "pending-project-choice");
  await expect(page.getByRole("status", { name: "Opened actions" })).toHaveText("Draft: server; folders: /srv/team-two/apps/client, /srv/team-two/shared");
  await finishScratch(page);
  await expect(page.getByRole("status", { name: "Opened actions" })).not.toContainText("scratch");
});

test("Welcome respects workspace settings opened during Scratch creation", async ({ page }) => {
  await openWelcome(page, "pending-scratch&navigation");
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await page.locator(".welcome-recent-open").nth(1).click();
  await expect(page.getByRole("heading", { name: "workspace opened" })).toBeVisible();
  await finishScratch(page);
  await expect(page.getByRole("status", { name: "Opened actions" })).toHaveText("No action opened");
});

for (const [label, result] of [["Model providers", "Model providers opened"], ["Create workspace", "Create workspace opened"]]) {
  test(`Welcome respects ${label} opened during Scratch creation`, async ({ page }) => {
    await openWelcome(page, "pending-scratch");
    await page.getByRole("button", { name: "New conversation", exact: true }).click();
    await page.getByRole("button", { name: label, exact: true }).click();
    await finishScratch(page);
    await expect(page.getByRole("status", { name: "Opened actions" })).toHaveText(result);
  });
}

test("Welcome distinguishes same-name workspace conversation launchers", async ({ page }) => {
  await openWelcome(page);
  const remote = page.locator(".welcome-recent-add").nth(2);
  await remote.focus();
  await capture(page, "workspace-launcher-names");
  await expect(remote).toHaveAccessibleName(/Release server.*\/opt\/team-one\/apps\/client/s);
  await expect(page.locator(".welcome-recent-add").nth(1)).toHaveAttribute("title", /\/srv\/team-two\/apps\/client.*\/srv\/team-two\/shared/s);
});

test("Welcome waits for the workspace catalog before showing its empty state", async ({ page }) => {
  await openWelcome(page, "pending-workspaces");
  await capture(page, "workspace-discovery");
  await expect(page.getByText("Loading workspaces…", { exact: true })).toBeVisible();
  await expect(page.getByText("No workspaces yet.", { exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).welcomeAudit.finishWorkspaces());
  await expect(page.locator(".welcome-recent-item")).toHaveCount(3);
});

