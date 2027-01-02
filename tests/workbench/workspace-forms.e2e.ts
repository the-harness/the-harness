import { expect, test } from "@playwright/test";
import {
  resolveWebPackage,
  startFixtureServer,
  type FixtureServer,
} from "./fixtures/start-fixture-server";

const browserName = process.env.WORKSPACE_FORMS_BROWSER === "webkit" ? "webkit" : "chromium";
test.use({ browserName });

const services = new Set([
  "@harness/rpc",
  "@harness/state-sync",
  "@harness/agent-preset/contract",
  "@harness/ui-di",
  "@harness/ui-file-picker",
  "@harness/ui-tabs",
  "@harness/ui-workspace",
]);
let fixtureServer: FixtureServer | undefined;

test.beforeAll(async () => {
  fixtureServer = await startFixtureServer({
    fixture: "workspace-forms",
    unocss: true,
    resolveWorkspacePackages: true,
    resolveId: (id, importer, mock) =>
      importer?.includes("/ui-workspace-settings/src/panels/WorkspacePanel.vue") && services.has(id)
        ? mock
        : undefined,
    resolve: {
      alias: { "reka-ui": resolveWebPackage("reka-ui").replace(/\.cjs$/, ".js") },
      dedupe: ["vue", "@vue/reactivity", "@vue/runtime-core", "@vue/runtime-dom"],
    },
  });
});

test.afterAll(async () => {
  await fixtureServer?.close();
});
test.beforeEach(async ({ page }) => {
  await page.goto(fixtureServer!.url);
  await page.getByRole("textbox", { name: "Workspace name", exact: true }).waitFor();
});

test("workspace agent choices refresh after configuration changes", async ({ page }) => {
  const trigger = page.getByRole("combobox", { name: "Default coding agent" });
  await trigger.click();
  await page.getByRole("option", { name: "Agent A", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.evaluate(() => (window as any).fixture.replaceCatalog());
  await trigger.click();
  await expect(page.getByRole("option", { name: "Agent C", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "Agent A", exact: true })).toHaveCount(0);
});

test("workspace switches close the previous workspace agent choice", async ({ page }) => {
  await page.getByRole("combobox", { name: "Default coding agent" }).click();
  await page.getByRole("listbox", { name: "Default coding agent" }).waitFor();
  await page.evaluate(() => (window as any).fixture.selectWorkspace("second"));
  await expect(page.locator('input[aria-label="Workspace name"]')).toHaveValue("Second workspace");
  await expect(page.getByRole("listbox", { name: "Default coding agent" })).toBeHidden();
  expect(await page.evaluate(() => (window as any).fixture.workspaces[1].defaultPresetId)).toBe("agent-b");
});

test("a removed workspace target never edits another workspace", async ({ page }) => {
  await page.evaluate(() => (window as any).fixture.selectWorkspace("removed-workspace"));
  await expect(page.getByRole("textbox", { name: "Workspace name", exact: true })).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("This workspace is no longer available.");
});

test("workspace name validation leaves the next setting readable in a narrow editor", async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 700 });
  await page.getByRole("textbox", { name: "Workspace name", exact: true }).fill("");
  const message = page.getByRole("status");
  await expect(message).toContainText("A workspace name must be provided.");
  const error = await message.boundingBox();
  const next = await page.locator(".vs-setting-item-list .vs-setting-title").boundingBox();
  expect(error!.y + error!.height).toBeLessThanOrEqual(next!.y);
  expect(await page.locator(".vs-settings-scroll").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("workspace name blur displays the persisted normalized name", async ({ page }) => {
  const name = page.getByRole("textbox", { name: "Workspace name", exact: true });
  await name.fill("  First workspace  ");
  await name.press("Tab");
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
    await page.goto(new URL("/workspace-agent-touch?token=workspace-forms", fixtureServer!.url).href);
    await page.evaluate(async () => (await import("/apps/web/tests/workspace-agent-touch.fixture.ts")).mount());
    const trigger = page.getByRole("combobox", { name: "Default coding agent", exact: true });
    await trigger.tap();
    const current = page.getByRole("option", { name: "Coding agent 45", exact: true });
    await expect(page.getByRole("listbox")).toBeVisible();
    await expect(current).toBeInViewport({ ratio: 1 });
    await expect(current).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("option", { name: "Coding agent 46", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(trigger).toHaveText("Coding agent 46");
  });
});
