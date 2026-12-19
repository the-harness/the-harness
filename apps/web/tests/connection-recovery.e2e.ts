import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer, type ViteDevServer } from "vite-plus";
import { expect, test, type Page } from "@playwright/test";

let vite: ViteDevServer;
let server: ReturnType<typeof createHttpServer>;
let url: string;
const evidenceDirectory = process.env.CONNECTION_RECOVERY_EVIDENCE;

test.beforeAll(async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  vite = await createViteServer({ root, configFile: `${root}/vite.config.ts`, server: { middlewareMode: true, warmup: { clientFiles: [] } } });
  server = createHttpServer(vite.middlewares);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(async () => {
  await vite?.close();
  if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function evidence(page: Page, name: string) {
  if (!evidenceDirectory) return;
  mkdirSync(evidenceDirectory, { recursive: true });
  await page.screenshot({ path: `${evidenceDirectory}/${name}.png`, animations: "disabled" });
}

async function mount(page: Page, mode: "auth" | "ssh-settings" | "connection", options = {}) {
  await page.route("**/connection-recovery-fixture?*", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>' }));
  await page.goto(`${url}/connection-recovery-fixture?token=connection-recovery-test`);
  await page.evaluate(async ({ mode, options }) => (await import("/tests/auth-connection.fixture.ts")).mount(mode, options), { mode, options });
}

for (const failure of ["throw new Error('Synthetic startup failure')", "Promise.reject(new Error('Synthetic startup failure'))"]) {
  test(`startup execution failure offers recovery: ${failure.startsWith("throw") ? "error" : "rejection"}`, async ({ page }) => {
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8").replace('src="/src/main.ts"', 'src="/startup-recovery.js"');
    await page.route("**/startup-recovery?*", (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.route("**/startup-recovery.js", (route) => route.fulfill({ contentType: "text/javascript", body: failure }));
    await page.goto(`${url}/startup-recovery?token=startup-recovery-test`);
    await page.waitForTimeout(150);
    await evidence(page, `startup-${failure.startsWith("throw") ? "error" : "rejection"}`);
    await expect(page.getByRole("alert")).toContainText("Unable to load Harness");
    await expect(page.getByRole("link", { name: "Reload Harness" })).toBeVisible();
    await expect(page.getByRole("status")).toHaveCount(0);
  });
}

test("startup failure in App keeps light theme after ui-auth styles load", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.route("**/src/App.vue", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: 'throw new Error("Synthetic App startup failure"); export default {};',
    }),
  );
  await page.goto(`${url}/?token=startup-recovery-test`);
  await expect(page.getByRole("alert")).toContainText("Unable to load Harness");
  expect(await page.locator('style[data-vite-dev-id*="login.css"]').count()).toBeGreaterThan(0);
  expect(await page.locator('style[data-vite-dev-id*="tokens.css"]').count()).toBe(0);
  await expect(page.locator(".harness-boot-shell")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(page.locator(".harness-boot-main")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(page.locator(".harness-boot-bar")).toHaveCSS("background-color", "rgb(250, 250, 253)");
});

test("failed authentication status can be rechecked without a password", async ({ page }) => {
  let checks = 0;
  await page.route("**/api/auth/status", (route) => route.fulfill(++checks === 1 ? { status: 503, json: {} } : { json: { authRequired: false } }));
  await mount(page, "auth");
  await expect(page.getByRole("alert")).toContainText("Unable to check authentication");
  await evidence(page, "auth-check-retry");
  await page.getByRole("button", { name: "Retry authentication check", exact: true }).click();
  await expect(page.getByText("Authenticated", { exact: true })).toBeVisible();
  expect(checks).toBe(2);
});

test("SSH config discovery failure is visible and retryable in settings", async ({ page }) => {
  await mount(page, "ssh-settings", { failConfig: true });
  await page.getByRole("button", { name: "Add SSH Harness", exact: true }).click();
  await expect(page.getByLabel("SSH Host", { exact: true })).toBeVisible();
  await evidence(page, "ssh-config-error");
  await expect(page.getByRole("alert")).toContainText("Unable to read ~/.ssh/config");
  await expect(page.getByRole("button", { name: "Retry loading SSH config", exact: true })).toBeVisible();
  await page.evaluate(async () => (await import("/tests/auth-connection.fixture.ts")).setConfigFailure(false));
  await page.getByRole("button", { name: "Retry loading SSH config", exact: true }).click();
  await expect(page.getByRole("button", { name: "devbox.test", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("canceling SSH settings restores focus to the add action", async ({ page }) => {
  await mount(page, "ssh-settings");
  await page.getByRole("button", { name: "Add SSH Harness", exact: true }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await evidence(page, "ssh-cancel-focus");
  await expect(page.getByRole("button", { name: "Add SSH Harness", exact: true })).toBeFocused();
});

test("invalid SSH port identifies and focuses the field without adding a host", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await mount(page, "ssh-settings");
  await page.getByRole("button", { name: "Add SSH Harness", exact: true }).click();
  await page.getByLabel("SSH Host", { exact: true }).fill("synthetic.test");
  const port = page.getByLabel("Port", { exact: true });
  await port.fill("65536");
  await page.getByRole("button", { name: "Add & Connect", exact: true }).click();
  await evidence(page, "ssh-invalid-port");
  await expect(port).toBeFocused();
  await expect(port).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toContainText("Port must be an integer between 1 and 65535");
  await port.fill("2222");
  await expect(port).not.toHaveAttribute("aria-invalid", "true");
});

test("connection actions become busy before server state catches up", async ({ page }) => {
  await page.routeWebSocket("**/api/transport/ws", () => {});
  await mount(page, "connection");
  await page.evaluate(async () => (await import("/tests/auth-connection.fixture.ts")).startConnection());
  await page.getByRole("button", { name: "Harness connection", exact: true }).click();
  const connect = page.locator(".connection-harness-action");
  await connect.click();
  await evidence(page, "ssh-connect-local-progress");
  await expect(connect).toBeDisabled();
  await expect(connect).toContainText("Connecting");
  await connect.dispatchEvent("click");
  expect(await page.evaluate(async () => (await import("/tests/auth-connection.fixture.ts")).counts().connectCalls)).toBe(1);
  await page.evaluate(async () => (await import("/tests/auth-connection.fixture.ts")).rejectConnect());
  await expect(page.locator('[role="status"]')).toContainText("Synthetic connection failure");
  await expect(connect).toBeEnabled();
});
