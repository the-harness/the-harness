import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const browserName = process.env.WORKSPACE_FORMS_BROWSER === "webkit" ? "webkit" : "chromium";
test.use({ browserName });

const root = fileURLToPath(new URL("../../", import.meta.url));
const artifacts = fileURLToPath(new URL("../../temp/artifacts/web-ux-next/workspace-forms/", import.meta.url));
const url = "http://127.0.0.1:28664/tests/workbench/fixtures/workspace-forms/index.html?token=workspace-forms";
let server: ChildProcess;
let output = "";

test.beforeAll(async () => {
  await mkdir(artifacts, { recursive: true });
  server = spawn(process.execPath, ["tests/workbench/fixtures/workspace-forms/server.mjs"], { cwd: root, stdio: "pipe" });
  server.stdout?.on("data", chunk => { output += chunk; });
  server.stderr?.on("data", chunk => { output += chunk; });
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(url)).ok) return; } catch {}
    if (server.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Workspace form fixture did not start: ${output}`);
});

test.afterAll(async () => {
  if (server?.exitCode === null) { server.kill(); await once(server, "exit"); }
});
test.beforeEach(async ({ page }) => {
  await page.goto(url);
  await page.getByRole("textbox", { name: "Workspace name", exact: true }).waitFor();
});

async function screenshot(page: Page, name: string) {
  await page.screenshot({ path: `${artifacts}/${process.env.UX_BEFORE ? "before" : "after"}-${name}.png` });
}

test("workspace agent choices refresh after configuration changes", async ({ page }) => {
  const trigger = page.getByRole("combobox", { name: "Default coding agent" });
  await trigger.click();
  await page.getByRole("option", { name: "Agent A", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.evaluate(() => (window as any).fixture.replaceCatalog());
  await trigger.click();
  await screenshot(page, "agent-refresh");
  await expect(page.getByRole("option", { name: "Agent C", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "Agent A", exact: true })).toHaveCount(0);
});

test("workspace switches close the previous workspace agent choice", async ({ page }) => {
  await page.getByRole("combobox", { name: "Default coding agent" }).click();
  await page.getByRole("listbox", { name: "Default coding agent" }).waitFor();
  await page.evaluate(() => (window as any).fixture.selectWorkspace("second"));
  await expect(page.locator('input[aria-label="Workspace name"]')).toHaveValue("Second workspace");
  await screenshot(page, "agent-owner");
  await expect(page.getByRole("listbox", { name: "Default coding agent" })).toBeHidden();
  expect(await page.evaluate(() => (window as any).fixture.workspaces[1].defaultPresetId)).toBe("agent-b");
});

test("a removed workspace target never edits another workspace", async ({ page }) => {
  await page.evaluate(() => (window as any).fixture.selectWorkspace("removed-workspace"));
  await screenshot(page, "missing-workspace");
  await expect(page.getByRole("textbox", { name: "Workspace name", exact: true })).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("This workspace is no longer available.");
});

test("workspace name validation leaves the next setting readable in a narrow editor", async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 700 });
  await page.getByRole("textbox", { name: "Workspace name", exact: true }).fill("");
  const message = page.getByRole("status");
  await expect(message).toContainText("A workspace name must be provided.");
  await screenshot(page, "name-validation");
  const error = await message.boundingBox();
  const next = await page.locator(".vs-setting-item-list .vs-setting-title").boundingBox();
  expect(error!.y + error!.height).toBeLessThanOrEqual(next!.y);
  expect(await page.locator(".vs-settings-scroll").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("workspace name blur displays the persisted normalized name", async ({ page }) => {
  const name = page.getByRole("textbox", { name: "Workspace name", exact: true });
  await name.fill("  First workspace  ");
  await name.press("Tab");
  await screenshot(page, "name-normalization");
  await expect(name).toHaveValue("First workspace");
  expect(await page.evaluate(() => (window as any).fixture.workspaces[0].name)).toBe("First workspace");
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("the workspace agent selector also retains its touch-opened option focus", async ({ page }) => {
    await page.route("**/workspace-agent-touch?token=workspace-forms", route => route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div>',
    }));
    await page.goto(new URL("/workspace-agent-touch?token=workspace-forms", url).href);
    await page.evaluate(async () => (await import("/apps/web/tests/workspace-agent-touch.fixture.ts")).mount());
    const trigger = page.getByRole("combobox", { name: "Default coding agent", exact: true });
    await trigger.tap();
    const current = page.getByRole("option", { name: "Coding agent 45", exact: true });
    await expect(page.getByRole("listbox")).toBeVisible();
    await screenshot(page, `supplementary-${browserName}-touch-workspace-agent`);
    await expect(current).toBeInViewport({ ratio: 1 });
    await expect(current).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("option", { name: "Coding agent 46", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(trigger).toHaveText("Coding agent 46");
  });
});
