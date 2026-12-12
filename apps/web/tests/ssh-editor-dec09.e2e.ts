import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer, type ViteDevServer } from "vite-plus";
import { expect, test, type Page } from "@playwright/test";

let vite: ViteDevServer;
let server: ReturnType<typeof createHttpServer>;
let url: string;
const fixture = "/tests/ssh-editor-dec09.fixture.ts";
const evidenceDirectory = process.env.SSH_EDITOR_EVIDENCE;
test.use({ viewport: { width: 800, height: 580 } });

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

async function mount(page: Page, mode: "settings" | "remote" = "settings", options = {}) {
  await page.route("**/ssh-editor-fixture?*", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>' }));
  await page.goto(`${url}/ssh-editor-fixture?token=ssh-editor-test`);
  await page.evaluate(async ({ fixture, mode, options }) => (await import(fixture)).mount(mode, options), { fixture, mode, options });
}

async function evidence(page: Page, name: string) {
  if (!evidenceDirectory) return;
  mkdirSync(evidenceDirectory, { recursive: true });
  await page.screenshot({ path: `${evidenceDirectory}/${name}.png`, animations: "disabled" });
  writeFileSync(`${evidenceDirectory}/${name}.aria.txt`, await page.locator("body").ariaSnapshot());
}

async function openForm(page: Page) {
  await page.getByRole("button", { name: "Add SSH Harness", exact: true }).click();
  await expect(page.getByLabel("SSH Host", { exact: true })).toBeFocused();
}

test("SSH config selection updates its generated display name and preserves a custom name", async ({ page }) => {
  await mount(page);
  await openForm(page);
  await page.getByRole("button", { name: "build", exact: true }).click();
  await page.getByRole("button", { name: "review", exact: true }).click();
  await evidence(page, "config-name-identity");
  await expect(page.getByLabel("SSH Host", { exact: true })).toHaveValue("review");
  await expect(page.getByLabel("Display Name", { exact: true })).toHaveValue("review");
  await page.getByLabel("SSH Host", { exact: true }).fill("manual.example.test");
  await page.getByRole("button", { name: "build", exact: true }).click();
  await expect(page.getByLabel("Display Name", { exact: true })).toHaveValue("build");
  await page.getByLabel("Display Name", { exact: true }).fill("Team review box");
  await page.getByRole("button", { name: "build", exact: true }).click();
  await expect(page.getByLabel("Display Name", { exact: true })).toHaveValue("Team review box");
});

test("retrying SSH config discovery returns keyboard focus to the form", async ({ page }) => {
  await mount(page, "settings", { configFailure: true });
  await openForm(page);
  const retry = page.getByRole("button", { name: "Retry loading SSH config", exact: true });
  await expect(retry).toBeVisible();
  await page.evaluate(async (fixture) => (await import(fixture)).setConfigFailure(false), fixture);
  await retry.focus();
  await retry.press("Enter");
  await expect(page.getByRole("button", { name: "build", exact: true })).toBeVisible();
  await evidence(page, "config-retry-focus");
  await expect(page.getByLabel("SSH Host", { exact: true })).toBeFocused();
});

test("adding an SSH host keeps keyboard navigation after the form closes", async ({ page }) => {
  await mount(page);
  await openForm(page);
  await page.getByLabel("SSH Host", { exact: true }).fill("user@new.example.test");
  const submit = page.getByRole("button", { name: "Add & Connect", exact: true });
  await submit.focus();
  await submit.press("Enter");
  await expect(page.getByRole("button", { name: "Connecting…", exact: true })).toBeVisible();
  expect(await page.evaluate(async (fixture) => (await import(fixture)).requests().added, fixture)).toEqual([
    { host: "user@new.example.test", name: "user@new.example.test" },
  ]);
  await page.evaluate(async (fixture) => (await import(fixture)).finishConnection(), fixture);
  const add = page.getByRole("button", { name: "Add SSH Harness", exact: true });
  await expect(add).toBeEnabled();
  await evidence(page, "add-complete-focus");
  await expect(add).toBeFocused();
});

async function enterNewRemoteHost(page: Page) {
  await page.getByRole("button", { name: "Add remote workspace", exact: true }).click();
  await page.getByRole("option").filter({ hasText: "Add New SSH Host" }).click();
  const input = page.getByRole("textbox");
  await input.fill('ssh -p 2222 -i "/synthetic/key file" user@new.example.test');
  await input.press("Enter");
  await expect(page.getByText("Add New SSH Host (2/2)", { exact: true })).toBeVisible();
  return input;
}

test("the SSH wizard keeps invalid literal aliases editable before saving", async ({ page }) => {
  await mount(page, "remote");
  const input = await enterNewRemoteHost(page);
  await input.fill("!review");
  await input.press("Enter");
  await evidence(page, "invalid-config-alias");
  await expect(page.getByText("Add New SSH Host (2/2)", { exact: true })).toBeVisible();
  expect(await page.evaluate(async (fixture) => (await import(fixture)).requests().saved.length, fixture)).toBe(0);
});

test("a failed SSH config save preserves the alias draft for retry", async ({ page }) => {
  await mount(page, "remote", { saveFailure: true });
  const input = await enterNewRemoteHost(page);
  await input.fill("team-review");
  await input.press("Enter");
  await expect(page.locator('[role="status"][aria-label="Notifications"]')).toContainText("Synthetic config write failure");
  await evidence(page, "config-save-retry");
  await expect(page.getByText("Add New SSH Host (2/2)", { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveValue("team-review");
  await expect(page.getByRole("dialog")).toContainText("Synthetic config write failure");
  await page.evaluate(async (fixture) => (await import(fixture)).setSaveFailure(false), fixture);
  await page.getByRole("textbox").press("Enter");
  await expect.poll(async () => page.evaluate(async (fixture) => (await import(fixture)).requests().saved.length, fixture)).toBe(2);
  const saved = await page.evaluate(async (fixture) => (await import(fixture)).requests().saved.at(-1), fixture);
  expect(saved).toEqual({ alias: "team-review", hostName: "new.example.test", user: "user", port: 2222, identityFile: "/synthetic/key file" });
});
