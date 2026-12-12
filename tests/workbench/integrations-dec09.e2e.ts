import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(60_000);
const fixture = "/tests/integrations-dec09.fixture.ts";
async function open(page: Page, view = "list") {
  await page.goto(`/tests/integrations-dec09.fixture.html?view=${view}`);
  await expect(page.locator("#app[data-v-app] main")).toBeVisible();
}
async function call(page: Page, name: string, ...args: unknown[]) {
  return page.evaluate(async ({ fixture, name, args }) => (await import(fixture))[name](...args), { fixture, name, args });
}
async function capture(page: Page, name: string) {
  const directory = `temp/artifacts/web-ux-dec09/integrations/${process.env.UX_BEFORE ? "before" : "after"}`;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}.png`, animations: "disabled" });
}
async function edit(page: Page) {
  await open(page);
  await page.getByRole("button", { name: "Edit server", exact: true }).click();
}

test("MCP pending authorization can be cancelled and reports cancellation errors", async ({ page }) => {
  await open(page, "pending");
  await capture(page, "oauth-pending-cancel");
  const cancel = page.getByRole("button", { name: "Cancel sign in", exact: true });
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect(cancel).toBeDisabled();
  await call(page, "complete", "cancelOAuth", undefined, "Cannot cancel authorization");
  await expect(page.getByText("Cannot cancel authorization", { exact: true })).toBeVisible();
  await expect(cancel).toBeEnabled();
});

test("MCP pending authorization cannot restart the active flow", async ({ page }) => {
  await open(page, "pending");
  await capture(page, "oauth-pending-state");
  await expect(page.getByRole("button", { name: "Waiting…", exact: true })).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Waiting for authorization" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toHaveCount(0);
});

test("MCP opens authorization before the asynchronous request loses user activation", async ({ page }) => {
  let popup: Page | undefined;
  page.on("popup", (opened) => { popup = opened; });
  const authorizationUrl = "https://identity.example.test/authorize";
  await page.context().route(authorizationUrl, (route) => {
    return route.fulfill({ contentType: "text/html", body: "<title>Authorization provider</title>" });
  });
  await open(page);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  if (process.env.UX_BEFORE) await capture(page, "oauth-activation");
  await expect.poll(() => popup?.url()).toBe("about:blank");
  await call(page, "complete", "beginOAuth", { authUrl: authorizationUrl });
  await expect.poll(() => popup?.url()).toBe(authorizationUrl);
  expect(await popup!.evaluate(() => window.opener)).toBe(null);
  if (!process.env.UX_BEFORE) await capture(page, "oauth-activation");
  await popup!.close();
});

test("MCP blocked authorization popup provides a direct continuation link", async ({ page }) => {
  await page.addInitScript(() => { window.open = () => null; });
  await open(page);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await call(page, "updateServer", { authStatus: "oauth_pending" });
  await call(page, "complete", "beginOAuth", { authUrl: "https://identity.example.test/authorize" });
  await capture(page, "oauth-blocked-popup");
  const link = page.getByRole("link", { name: "Continue sign in", exact: true });
  await expect(link).toHaveAttribute("href", "https://identity.example.test/authorize");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(page.getByText("Complete authorization in the opened browser tab.", { exact: true })).toHaveCount(0);
});

test("MCP closes its placeholder tab when authorization fails", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { popupClosed: false });
    window.open = (() => ({ opener: window, close: () => (window as any).popupClosed = true })) as typeof window.open;
  });
  await open(page);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await call(page, "complete", "beginOAuth", undefined, "Identity service unavailable");
  await expect(page.getByText("Identity service unavailable", { exact: true })).toBeVisible();
  await capture(page, "oauth-failed-popup");
  expect(await page.evaluate(() => (window as any).popupClosed)).toBe(true);
});

test("MCP does not open stale editors while a server action is pending", async ({ page }) => {
  await open(page);
  await page.getByRole("switch", { name: "Toggle Workspace MCP" }).click();
  await capture(page, "server-pending-edit");
  await expect(page.getByRole("button", { name: "Edit server", exact: true })).toBeDisabled();
});

for (const [name, configuration, field] of [
  ["enabled flag", { command: "node", enabled: "false" }, "enabled"],
  ["authentication mode", { type: "http", url: "https://mcp.example.test", authMode: "basic" }, "authMode"],
  ["transport", { type: "websocket", url: "https://mcp.example.test" }, "type"],
  ["OAuth callback port", { type: "http", url: "https://mcp.example.test", oauth: { callbackPort: "54321" } }, "oauth.callbackPort"],
  ["timeout", { command: "node", startupTimeoutMs: [5000] }, "startupTimeoutMs"],
] as const) {
  test(`MCP JSON rejects an invalid ${name} without silently changing it`, async ({ page }) => {
    await edit(page);
    await page.getByRole("tab", { name: "JSON", exact: true }).click();
    await page.getByRole("textbox", { name: "MCP JSON configuration" }).fill(JSON.stringify(configuration, null, 2));
    await page.getByRole("button", { name: "Test Connection", exact: true }).click();
    await capture(page, `json-${field.replaceAll(".", "-")}`);
    await expect(page.getByRole("alert").last()).toContainText(`Invalid ${field}`);
    await expect(page.getByRole("status", { name: "Submitted configuration" })).toHaveText("");
    await page.getByRole("tab", { name: "Form", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "MCP JSON configuration" })).toBeVisible();
  });
}

test("MCP load errors do not claim the server catalog is empty", async ({ page }) => {
  await open(page, "load-error");
  await expect(page.getByRole("alert")).toContainText("MCP catalog unavailable");
  await capture(page, "catalog-load-error");
  await expect(page.getByText("No MCP servers configured.", { exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

test("MCP JSON validation reports the same error once", async ({ page }) => {
  await edit(page);
  await page.getByRole("tab", { name: "JSON", exact: true }).click();
  await page.getByRole("textbox", { name: "MCP JSON configuration" }).fill("{");
  await page.getByRole("button", { name: "Test Connection", exact: true }).click();
  await capture(page, "json-duplicate-error");
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(page.getByRole("alert")).toContainText("Invalid JSON");
});

test("MCP JSON imports an explicit name from a single server configuration", async ({ page }) => {
  await edit(page);
  await page.getByRole("tab", { name: "JSON", exact: true }).click();
  await page.getByRole("textbox", { name: "MCP JSON configuration" }).fill(JSON.stringify({ name: "Renamed server", command: "node" }, null, 2));
  await page.getByRole("tab", { name: "Form", exact: true }).click();
  await capture(page, "json-server-name");
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Renamed server");
});

for (const [field, configuration] of [
  ["cwd", { command: "node", cwd: 42 }],
  ["bearerToken", { type: "http", url: "https://mcp.example.test", bearerToken: 42 }],
  ["clearBearerToken", { type: "http", url: "https://mcp.example.test", clearBearerToken: "true" }],
  ["oauth.clientId", { type: "http", url: "https://mcp.example.test", oauth: { clientId: 42 } }],
  ["oauth.clientSecret", { type: "http", url: "https://mcp.example.test", oauth: { clientSecret: 42 } }],
  ["oauth.clearClientSecret", { type: "http", url: "https://mcp.example.test", oauth: { clearClientSecret: "true" } }],
] as const) {
  test(`MCP JSON rejects lossy optional ${field} values`, async ({ page }) => {
    await edit(page);
    await page.getByRole("tab", { name: "JSON", exact: true }).click();
    await page.getByRole("textbox", { name: "MCP JSON configuration" }).fill(JSON.stringify(configuration, null, 2));
    await page.getByRole("button", { name: "Test Connection", exact: true }).click();
    await expect(page.getByRole("alert").last()).toContainText(`Invalid ${field}`);
    await expect(page.getByRole("status", { name: "Submitted configuration" })).toHaveText("");
  });
}
