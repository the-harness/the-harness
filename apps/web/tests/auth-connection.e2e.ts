import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "../../../tests/workbench/fixtures.ts";

async function mount(page: Page, mode: "auth" | "connection" | "remote") {
  await page.route("**/auth-connection-fixture?*", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>' }));
  await page.goto("/auth-connection-fixture?token=auth-connection-test");
  await page.evaluate(async (mode) => (await import("/tests/auth-connection.fixture.ts")).mount(mode), mode);
}
async function evidence(page: Page, name: string) {
  if (!process.env.AUTH_CONNECTION_EVIDENCE) return;
  mkdirSync(process.env.AUTH_CONNECTION_EVIDENCE, { recursive: true });
  await page.screenshot({ path: `${process.env.AUTH_CONNECTION_EVIDENCE}/${name}.png` });
}
async function accelerateTimeout(page: Page) {
  await page.addInitScript(() => {
    const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = () => nativeTimeout(150);
  });
}

test("a stalled authentication check recovers to an actionable sign-in form", async ({ page }) => {
  await accelerateTimeout(page);
  await page.route("**/api/auth/status", () => {});
  await mount(page, "auth");
  await page.waitForTimeout(300);
  await evidence(page, "auth-status-timeout");
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible({ timeout: 1000 });
  await expect(page.getByRole("alert")).toContainText("Unable to check authentication");
});

test("a stalled login unlocks the password and explains how to retry", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.emulateMedia({ colorScheme: "light" });
  await accelerateTimeout(page);
  await page.route("**/api/auth/login", () => {});
  // A route-backed login document exercises the actual standalone script.
  await page.route("**/standalone-login?*", async (route) => {
    const { readFileSync } = await import("node:fs");
    const html = readFileSync(new URL("../../../packages/ui-auth/src/login.html", import.meta.url), "utf8").replace("/* @harness/ui-auth/login.css */", readFileSync(new URL("../../../packages/ui-auth/src/login.css", import.meta.url), "utf8"));
    await route.fulfill({ contentType: "text/html", body: html });
  });
  await page.goto("/standalone-login?token=auth-connection-test");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForTimeout(300);
  await evidence(page, "auth-login-timeout");
  await expect(page.getByRole("alert")).toContainText("timed out", { timeout: 1000 });
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
  await expect(page.getByLabel("Password", { exact: true })).toBeEditable();
});

test("connection details does not offer duplicate connects while the host is connecting", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.routeWebSocket("**/api/transport/ws", () => {});
  await mount(page, "connection");
  await page.evaluate(async () => { const fixture = await import("/tests/auth-connection.fixture.ts"); await fixture.startConnection(); fixture.setConnecting(); });
  await page.getByRole("button", { name: "Harness connection", exact: true }).click();
  await evidence(page, "remote-connecting");
  await expect(page.getByRole("button", { name: "Connecting to Synthetic devbox", exact: true })).toBeDisabled();
});

test("offline connection details reports offline immediately and disables retry", async ({ page }) => {
  await page.routeWebSocket("**/api/transport/ws", (socket) => { socket.onMessage((message) => { const frame = JSON.parse(String(message)); if (frame.type === "hello") socket.send(JSON.stringify({ type: "ready", id: frame.id })); }); });
  await mount(page, "connection");
  await page.evaluate(async () => { await (await import("/tests/auth-connection.fixture.ts")).startConnection(); window.dispatchEvent(new Event("offline")); });
  await page.getByRole("button", { name: "Harness connection", exact: true }).click();
  await evidence(page, "offline");
  await expect(page.locator(".connection-details-phase")).toHaveText("Offline");
  await expect(page.getByRole("button", { name: "Retry connection", exact: true })).toHaveAttribute("aria-disabled", "true");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".connection-details-phase")).toHaveText("Connected");
});

test("canceling an in-flight remote connection never opens the folder picker afterwards", async ({ page }) => {
  await mount(page, "remote");
  await page.getByRole("button", { name: "Add remote workspace" }).click();
  await page.getByRole("option").filter({ hasText: "devbox.test" }).click();
  await expect(page.getByText("Connecting to Synthetic devbox", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.evaluate(async () => (await import("/tests/auth-connection.fixture.ts")).resolveConnect());
  await page.waitForTimeout(100);
  await evidence(page, "remote-cancel");
  expect(await page.evaluate(async () => (await import("/tests/auth-connection.fixture.ts")).counts())).toEqual({ connectCalls: 1, folderCalls: 0 });
});

for (const command of ["ssh -J jump.test actual.test", "ssh -p 70000 actual.test", "ssh actual.test unwanted-command", "ssh 'actual.test"]) {
  test(`invalid SSH command remains editable: ${command}`, async ({ page }) => {
    await mount(page, "remote");
    await page.getByRole("button", { name: "Add remote workspace" }).click();
    await page.getByRole("option").filter({ hasText: "Add New SSH Host" }).click();
    const input = page.getByRole("textbox");
    await input.fill(command);
    await input.press("Enter");
    await evidence(page, `ssh-invalid-${command.includes("70000") ? "port" : command.includes("-J") ? "option" : command.includes("unwanted") ? "command" : "quote"}`);
    await expect(page.getByText("Add New SSH Host (1/2)", { exact: true })).toBeVisible();
    await expect(page.getByText("Enter a valid SSH host or command (e.g. user@host)", { exact: true })).toBeVisible();
  });
}


test("a stalled embedded sign-in also unlocks the password", async ({ page }) => {
  await accelerateTimeout(page);
  await page.route("**/api/auth/status", (route) => route.fulfill({ json: { authRequired: true } }));
  await page.route("**/api/auth/login", () => {});
  await mount(page, "auth");
  const input = page.getByLabel("Password", { exact: true });
  await input.fill("synthetic-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("timed out");
  await expect(input).toBeEditable();
});

test("a canceled remote connection failure stays dismissed", async ({ page }) => {
  await mount(page, "remote");
  await page.getByRole("button", { name: "Add remote workspace" }).click();
  await page.getByRole("option").filter({ hasText: "devbox.test" }).click();
  await expect(page.getByText("Connecting to Synthetic devbox", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.evaluate(async () => (await import("/tests/auth-connection.fixture.ts")).rejectConnect());
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("status")).toBeEmpty();
});

test("a supported SSH command keeps its target with user, port and quoted identity", async ({ page }) => {
  await mount(page, "remote");
  await page.getByRole("button", { name: "Add remote workspace" }).click();
  await page.getByRole("option").filter({ hasText: "Add New SSH Host" }).click();
  const input = page.getByRole("textbox");
  await input.fill('ssh -p 2222 -i "/synthetic/key file" user@actual.test');
  await input.press("Enter");
  await expect(page.getByText("Add New SSH Host (2/2)", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("actual.test");
});
