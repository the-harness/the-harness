import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer, type ViteDevServer } from "vite-plus";
import { expect, test, type Page } from "@playwright/test";

let vite: ViteDevServer;
let server: ReturnType<typeof createHttpServer>;
let url: string;
const fixture = "/tests/harness-settings-actions.fixture.ts";
const evidenceDirectory = process.env.HARNESS_SETTINGS_ACTIONS_EVIDENCE;
test.use({ viewport: { width: 800, height: 440 } });

test.beforeAll(async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  vite = await createViteServer({ root, configFile: `${root}/vite.config.ts`, server: { middlewareMode: true, watch: null, hmr: false, warmup: { clientFiles: [] } } });
  server = createHttpServer(vite.middlewares);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(async () => {
  await vite?.close();
  if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function mount(page: Page) {
  await page.route("**/harness-settings-actions-fixture?*", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>' }));
  await page.goto(`${url}/harness-settings-actions-fixture?token=harness-settings-actions-test`);
  await page.evaluate(async (fixture) => (await import(fixture)).mount(), fixture);
}

async function evidence(page: Page, name: string) {
  if (!evidenceDirectory) return;
  mkdirSync(evidenceDirectory, { recursive: true });
  await page.screenshot({ path: `${evidenceDirectory}/${name}.png`, animations: "disabled" });
  writeFileSync(`${evidenceDirectory}/${name}.aria.txt`, await page.locator("body").ariaSnapshot());
}

const row = (page: Page, name = "Build server") => page.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });

test("settings prevents duplicate or conflicting SSH actions before catalog updates and allows retry", async ({ page }) => {
  await mount(page);
  const host = row(page);
  const connect = host.getByRole("button", { name: /^Connect/ });
  await connect.click();
  await connect.dispatchEvent("click");
  await evidence(page, "connect-pending");
  expect(await page.evaluate(async (fixture) => (await import(fixture)).counts(), fixture)).toEqual({ connect: 1, remove: 0 });
  await expect(host.getByRole("button", { name: /^Connecting/ })).toBeDisabled();
  const remove = host.getByRole("button", { name: /^Remov/ });
  await expect(remove).toBeDisabled();
  await remove.dispatchEvent("click");
  expect(await page.evaluate(async (fixture) => (await import(fixture)).counts(), fixture)).toEqual({ connect: 1, remove: 0 });
  await expect(row(page, "Review server").getByRole("button", { name: /^Connect/ })).toBeEnabled();
  await page.evaluate(async (fixture) => (await import(fixture)).reject(), fixture);
  await expect(page.getByRole("status", { name: "Notifications" })).toContainText("Connection refused by fixture");
  await expect(connect).toBeEnabled();
  await expect(connect).toBeFocused();
  await connect.press("Enter");
  expect(await page.evaluate(async (fixture) => (await import(fixture)).counts().connect, fixture)).toBe(2);
  await page.evaluate(async (fixture) => (await import(fixture)).resolve(), fixture);
  await expect(host.getByRole("button", { name: /^Configure/ })).toBeFocused();
});

test("settings keeps a removing SSH host busy and focuses the next host after removal", async ({ page }) => {
  await mount(page);
  const host = row(page);
  const remove = host.getByRole("button", { name: /^Remov/ });
  await remove.click();
  await remove.dispatchEvent("click");
  await evidence(page, "remove-pending");
  expect(await page.evaluate(async (fixture) => (await import(fixture)).counts(), fixture)).toEqual({ connect: 0, remove: 1 });
  await expect(host.getByRole("button", { name: /^Removing/ })).toBeDisabled();
  await expect(host.getByRole("button", { name: /^Connect/ })).toBeDisabled();
  await page.evaluate(async (fixture) => (await import(fixture)).resolve(), fixture);
  await expect(host).toHaveCount(0);
  await expect(row(page, "Review server").getByRole("button", { name: /^Connect/ })).toBeFocused();
  await evidence(page, "remove-complete");
});

test("failed SSH removal restores its action without stealing focus moved elsewhere", async ({ page }) => {
  await mount(page);
  const remove = row(page).getByRole("button", { name: /^Remove/ });
  await remove.click();
  await page.evaluate(async (fixture) => (await import(fixture)).reject(), fixture);
  await expect(page.getByRole("status", { name: "Notifications" })).toContainText("Removal refused by fixture");
  await expect(remove).toBeEnabled();
  await expect(remove).toBeFocused();
  await remove.click();
  const outside = page.getByRole("button", { name: "Outside action" });
  await outside.focus();
  await page.evaluate(async (fixture) => (await import(fixture)).resolve(), fixture);
  await expect(row(page)).toHaveCount(0);
  await expect(outside).toBeFocused();
});

test("successful SSH connection keeps keyboard focus on its replacement action", async ({ page }) => {
  await mount(page);
  const host = row(page);
  const connect = host.getByRole("button", { name: /^Connect/ });
  await connect.focus();
  await connect.press("Enter");
  await page.evaluate(async (fixture) => (await import(fixture)).resolve(), fixture);
  await expect(host.getByRole("button", { name: /^Configure/ })).toBeVisible();
  await evidence(page, "connect-complete-focus");
  await expect(host.getByRole("button", { name: /^Configure/ })).toBeFocused();
});

test("removing a focused SSH host continues keyboard navigation on the next host", async ({ page }) => {
  await mount(page);
  const remove = row(page).getByRole("button", { name: /^Remove/ });
  await remove.focus();
  await remove.press("Enter");
  await page.evaluate(async (fixture) => (await import(fixture)).resolve(), fixture);
  await expect(row(page)).toHaveCount(0);
  await evidence(page, "remove-complete-focus");
  await expect(row(page, "Review server").getByRole("button", { name: /^Connect/ })).toBeFocused();
});

test("a host connecting in another view cannot be removed from settings", async ({ page }) => {
  await mount(page);
  await page.evaluate(async (fixture) => (await import(fixture)).setConnecting(), fixture);
  await evidence(page, "external-connect-pending");
  const remove = row(page).getByRole("button", { name: /^Remove/ });
  await expect(remove).toBeDisabled();
  await remove.dispatchEvent("click");
  expect(await page.evaluate(async (fixture) => (await import(fixture)).counts().remove, fixture)).toBe(0);
});
