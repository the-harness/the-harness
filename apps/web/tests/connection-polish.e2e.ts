import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page } from "../../../tests/workbench/fixtures.ts";

async function mount(page: Page, mode: "auth" | "connection" | "remote" | "ssh-settings", options: { failConfig?: boolean; pendingAdd?: boolean } = {}) {
  await page.route("**/connection-polish-fixture?*", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>' }));
  await page.goto("/connection-polish-fixture?token=connection-polish-test");
  await page.evaluate(async ({ mode, options }) => (await import("/tests/auth-connection.fixture.ts")).mount(mode, options), { mode, options });
}

async function evidence(page: Page, name: string) {
  if (!process.env.CONNECTION_POLISH_EVIDENCE) return;
  mkdirSync(process.env.CONNECTION_POLISH_EVIDENCE, { recursive: true });
  await page.screenshot({ path: `${process.env.CONNECTION_POLISH_EVIDENCE}/${name}.png`, animations: "disabled" });
  writeFileSync(`${process.env.CONNECTION_POLISH_EVIDENCE}/${name}.aria.txt`, await page.locator("body").ariaSnapshot());
}

test("authentication status checking keeps visible and announced progress", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 650 });
  await page.route("**/api/auth/status", () => {});
  await mount(page, "auth");
  await expect(page.locator(".harness-boot-shell")).toBeVisible();
  await evidence(page, "auth-status-progress");
  await expect(page.getByRole("status")).toHaveText("Checking authentication…");
  await expect(page.getByRole("status")).toBeInViewport();
});

test("connection details stays open for IME Escape and closes for plain Escape", async ({ page }) => {
  await mount(page, "connection");
  await page.getByRole("button", { name: "Harness connection", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Harness connection", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.dispatchEvent("keydown", { key: "Escape", code: "Escape", isComposing: true, bubbles: true });
  await evidence(page, "connection-ime-escape");
  await expect(dialog).toBeVisible();
  await dialog.dispatchEvent("keydown", { key: "Escape", code: "Escape", keyCode: 229, bubbles: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("connection actions identify the destination host to assistive technology", async ({ page }) => {
  await mount(page, "connection");
  await page.getByRole("button", { name: "Harness connection", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Harness connection", exact: true })).toBeVisible();
  await evidence(page, "connection-host-action");
  await expect(page.getByRole("button", { name: "Connect to Synthetic devbox", exact: true })).toBeVisible();
});

test("remote host discovery failure explains the missing SSH config hosts", async ({ page }) => {
  await mount(page, "remote", { failConfig: true });
  await page.getByRole("button", { name: "Add remote workspace" }).click();
  await expect(page.getByRole("option").filter({ hasText: "Add New SSH Host" })).toBeVisible();
  await evidence(page, "remote-config-error");
  await expect(page.getByRole("status")).toContainText("Failed to read ~/.ssh/config");
  await expect(page.getByRole("option").filter({ hasText: "Synthetic devbox" })).toBeVisible();
});

test("opening the SSH harness form focuses its first field", async ({ page }) => {
  await mount(page, "ssh-settings");
  const add = page.getByRole("button", { name: "Add SSH Harness", exact: true });
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("SSH Host", { exact: true })).toBeVisible();
  await evidence(page, "ssh-form-focus");
  await expect(page.getByLabel("SSH Host", { exact: true })).toBeFocused();
});

test("a pending SSH harness add keeps all submitted fields stable", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await mount(page, "ssh-settings", { pendingAdd: true });
  await page.getByRole("button", { name: "Add SSH Harness", exact: true }).click();
  const host = page.getByLabel("SSH Host", { exact: true });
  await host.fill("synthetic.test");
  await page.getByLabel("Display Name", { exact: true }).fill("Synthetic host");
  await page.getByRole("button", { name: "Add & Connect", exact: true }).click();
  await expect(page.getByRole("button", { name: "Connecting…", exact: true })).toBeDisabled();
  await host.click();
  await host.press("End");
  await page.keyboard.type("-edited");
  await evidence(page, "ssh-add-fields");
  await expect(host).toHaveValue("synthetic.test");
  await expect(page.getByLabel("Display Name", { exact: true })).not.toBeEditable();
  await expect(page.getByRole("button", { name: "devbox.test", exact: true })).toBeDisabled();
});

test("SSH connection progress remains visible after the harness was added", async ({ page }) => {
  await mount(page, "ssh-settings");
  await page.getByRole("button", { name: "Add SSH Harness", exact: true }).click();
  await page.getByLabel("SSH Host", { exact: true }).fill("synthetic.test");
  await page.getByRole("button", { name: "Add & Connect", exact: true }).click();
  await expect.poll(async () => page.evaluate(async () => (await import("/tests/auth-connection.fixture.ts")).counts().connectCalls)).toBe(1);
  await evidence(page, "ssh-connect-progress");
  await expect(page.getByRole("button", { name: "Connecting…", exact: true })).toBeDisabled();
  await page.evaluate(async () => (await import("/tests/auth-connection.fixture.ts")).resolveConnect());
  await expect(page.getByRole("button", { name: "Add SSH Harness", exact: true })).toBeEnabled();
});
