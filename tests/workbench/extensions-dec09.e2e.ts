import { mkdirSync } from "node:fs";
import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });

const fixture = "/tests/extensions-dec09.fixture.ts";
const entry = { id: "audit", displayName: "Audit Extension", source: "https://example.test/audit", version: "2.0.0", description: "Workspace extensions for the current Harness", iconUrl: "https://example.test/icon.svg" };
const plugin = { id: "kimi:audit", name: "Audit Extension", version: "1.0.0", activeVersion: "1.0.0", enabled: true, state: "enabled", description: entry.description, iconUrl: undefined as string | undefined, source: { $variants: ["harness:kimi-plugins:source"], location: entry.source } };

async function call(page: Page, name: string) {
  return page.evaluate(async ({ fixture, name }) => (await import(fixture))[name](), { fixture, name });
}

async function capture(page: Page, name: string) {
  const directory = `${process.env.EXTENSIONS_EVIDENCE ?? "temp/artifacts/web-ux-dec09-extensions"}/${process.env.UX_BEFORE ? "before" : "after"}`;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}.png`, animations: "disabled" });
}

async function open(page: Page, options: { installed?: boolean; pendingConfig?: boolean; state?: string; name?: string } = {}) {
  const requests: { route: string; body: unknown }[] = [];
  let installed = options.installed;
  let current = { ...plugin, name: options.name ?? plugin.name, state: options.state ?? plugin.state, enabled: options.state !== "disabled", activeVersion: options.state === "disabled" ? undefined : plugin.activeVersion };
  let publish: (() => void) | undefined;
  const managementResponses: ((error?: string) => void)[] = [];
  await page.route("https://example.test/icon.svg", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" rx="8" fill="#375b38"/><path d="m31 24-16 16 16 16m18-32 16 16-16 16" stroke="#b4e38a" stroke-width="6" fill="none"/></svg>' }));
  await page.routeWebSocket(url => url.pathname === "/api/transport/ws", socket => {
    const server = socket.connectToServer();
    const streams = new Map<string, string>();
    socket.onMessage(raw => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:open") {
        streams.set(frame.id, frame.route);
        const snapshot = (value: unknown) => socket.send(stringifyJsonFrame({ type: "stream:data", id: frame.id, data: { type: "snapshot", snapshot: { value } } }));
        if (frame.route === "stream:state-sync:extensions.extensions") {
          publish = () => snapshot(installed ? [current] : []);
          publish();
          return;
        }
        if (frame.route === "stream:state-sync:kimiPlugins.marketplaceConfig") {
          if (!options.pendingConfig) snapshot({ marketplaceUrl: "https://catalog.example.test", autoUpdate: true });
          return;
        }
      }
      if (frame.type === "request") {
        requests.push({ route: frame.route, body: frame.body });
        if (frame.route === "rpc:kimiPlugins.listMarketplace") {
          socket.send(stringifyJsonFrame({ type: "response", id: frame.id, ok: true, result: [entry] }));
          return;
        }
        if (frame.route === "rpc:extensions.install") {
          installed = true;
          current = { ...current, name: frame.body.displayName ?? "audit-plugin", iconUrl: frame.body.iconUrl };
          publish?.();
          socket.send(stringifyJsonFrame({ type: "response", id: frame.id, ok: true, result: current }));
          return;
        }
        if (["rpc:extensions.enable", "rpc:extensions.disable", "rpc:extensions.refresh", "rpc:extensions.uninstall"].includes(frame.route)) {
          managementResponses.push(error => socket.send(stringifyJsonFrame(error
            ? { type: "response", id: frame.id, ok: false, error }
            : { type: "response", id: frame.id, ok: true, result: undefined })));
          return;
        }
        if (frame.route === "rpc:kimiPlugins.setMarketplaceConfig") return;
      }
      server.send(raw);
    });
    server.onMessage(raw => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:data" && frame.data.type === "snapshot") {
        const route = streams.get(frame.id);
        if (route === "stream:state-sync:extensions.extensions") {
          publish = () => { frame.data.snapshot.value = installed ? [current] : []; socket.send(stringifyJsonFrame(frame)); };
          publish();
          return;
        }
        if (route === "stream:state-sync:kimiPlugins.marketplaceConfig" && options.pendingConfig) return;
      }
      socket.send(raw);
    });
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Extensions", exact: true }).click();
  await expect(page.locator(".extension-row")).toHaveCount(options.installed ? 2 : 1);
  return {
    requests,
    finishManagement(error?: string) { managementResponses.shift()?.(error); },
    update(patch: Partial<typeof current>) { current = { ...current, ...patch }; publish?.(); },
  };
}

test("marketplace detail primary action failures are visible", async ({ page }) => {
  await open(page, { installed: true });
  await call(page, "failingActions");
  await call(page, "openMarketplace");
  await page.locator(".extension-details").getByRole("button", { name: "Inspect Extension", exact: true }).click();
  await capture(page, "marketplace-action-error");
  await expect(page.getByText("Extension inspection failed", { exact: true })).toBeVisible();
});

for (const surface of ["row", "installed", "marketplace"]) test(`extension ${surface} submenu failures are visible`, async ({ page }) => {
  await open(page, { installed: true });
  await call(page, "failingActions");
  if (surface === "marketplace") await call(page, "openMarketplace");
  else if (surface === "installed") await page.getByRole("button", { name: "Open details for Audit Extension", exact: true }).first().click();
  const area = page.locator(surface === "row" ? ".extension-row" : ".extension-details").first();
  if (surface === "row") {
    await area.getByRole("button", { name: "Manage Audit Extension", exact: true }).click();
    await page.getByRole("menuitem", { name: "Extension Tools", exact: true }).hover();
  } else await area.getByRole("button", { name: "Extension Tools", exact: true }).click();
  await page.getByRole("menuitem", { name: "Inspect Nested Extension", exact: true }).click();
  await capture(page, `extension-${surface}-submenu-error`);
  await expect(page.getByText("Extension inspection failed", { exact: true })).toBeVisible();
});

test("marketplace detail tab title follows the installed extension name", async ({ page }) => {
  const state = await open(page, { installed: true });
  await call(page, "openMarketplace");
  state.update({ name: "Renamed Workspace Extension" });
  await expect(page.getByRole("heading", { name: "Renamed Workspace Extension", exact: true })).toBeVisible();
  await capture(page, "marketplace-tab-title");
  await expect(page.getByRole("tab", { name: "Renamed Workspace Extension", exact: true })).toBeVisible();
});

test("installed marketplace rows stay selected for an active marketplace details tab", async ({ page }) => {
  await open(page, { installed: true });
  await call(page, "openMarketplace");
  await expect(page.locator(".extension-details")).toBeVisible();
  await capture(page, "marketplace-row-selection");
  await expect(page.locator(".extension-row-target").last()).toHaveAttribute("aria-current", "true");
});


for (const surface of ["installed", "marketplace"]) test(`extension ${surface} details expose disabled state`, async ({ page }) => {
  await open(page, { installed: true, state: "disabled" });
  if (surface === "marketplace") await call(page, "openMarketplace");
  else await page.getByRole("button", { name: "Open details for Audit Extension", exact: true }).first().click();
  await capture(page, `extension-${surface}-disabled-state`);
  await expect(page.locator(".extension-details").getByRole("status")).toHaveText("Disabled");
});

test("marketplace settings wait for their initial configuration before accepting writes", async ({ page }) => {
  await open(page, { pendingConfig: true });
  await call(page, "openSettings");
  await expect(page.getByRole("textbox", { name: "Kimi Plugin Marketplace URL", exact: true })).toBeVisible();
  await capture(page, "marketplace-config-loading");
  await expect(page.getByRole("textbox", { name: "Kimi Plugin Marketplace URL", exact: true })).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: "Enable automatic updates", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Reset", exact: true })).toBeDisabled();
  await expect(page.getByRole("status").filter({ hasText: "Loading marketplace settings…" })).toBeVisible();
});

test("quick-pick marketplace installs retain catalog name and icon metadata", async ({ page }) => {
  const state = await open(page);
  await page.getByRole("button", { name: "Extensions Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Browse Kimi Marketplace…", exact: true }).click();
  await page.getByRole("option", { name: /Audit Extension/ }).click();
  await expect.poll(() => state.requests.filter(request => request.route === "rpc:extensions.install").length).toBe(1);
  await expect(page.locator(".extension-details")).toBeVisible();
  await capture(page, "marketplace-quick-pick-metadata");
  expect(state.requests.find(request => request.route === "rpc:extensions.install")!.body).toMatchObject({ displayName: entry.displayName, iconUrl: entry.iconUrl });
});

test("marketplace search matches the installed name shown in its row", async ({ page }) => {
  await open(page, { installed: true, name: "Workspace Helper" });
  await page.getByRole("searchbox").fill("Workspace Helper");
  await capture(page, "marketplace-installed-name-search");
  await expect(page.locator(".extension-row-target")).toHaveCount(2);
});

test("marketplace URL Enter does not save while IME composition is active", async ({ page }) => {
  const state = await open(page);
  await call(page, "openSettings");
  const url = page.getByRole("textbox", { name: "Kimi Plugin Marketplace URL", exact: true });
  await expect(url).toHaveValue("https://catalog.example.test");
  await url.fill("https://next.example.test");
  await url.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
  await capture(page, "marketplace-url-composition");
  expect(state.requests.filter(request => request.route === "rpc:kimiPlugins.setMarketplaceConfig")).toHaveLength(0);
});

for (const { action, state, route } of [
  { action: "Disable", state: "enabled", route: "disable" },
  { action: "Enable", state: "disabled", route: "enable" },
  { action: "Retry", state: "failed", route: "refresh" },
  { action: "Uninstall", state: "enabled", route: "uninstall" },
]) test(`extension ${action} prevents repeated management and recovers after failure`, async ({ page }) => {
  const control = await open(page, { installed: true, state });
  await page.getByRole("button", { name: "Open details for Audit Extension", exact: true }).first().click();
  const button = page.locator(".extension-details").getByRole("button", { name: action, exact: true });
  await button.click();
  await expect.poll(() => control.requests.filter(request => request.route === `rpc:extensions.${route}`).length).toBe(1);
  await button.evaluate(element => (element as HTMLButtonElement).click());
  await capture(page, `extension-pending-${route}`);
  await expect(button).toBeDisabled();
  expect(control.requests.filter(request => request.route === `rpc:extensions.${route}`)).toHaveLength(1);
  await expect(page.locator(".extension-details").getByRole("group", { name: "Extension management" })).toHaveAttribute("aria-busy", "true");
  control.finishManagement("Extension management temporarily unavailable");
  await expect(button).toBeEnabled();
  await expect(button).toBeFocused();
  await expect(page.getByText("Extension management temporarily unavailable", { exact: true })).toBeVisible();
  await expect(page.locator(".extension-details").getByRole("button", { name: action === "Uninstall" ? "Disable" : "Uninstall", exact: true })).toBeEnabled();
});

test("marketplace extension details share pending management controls", async ({ page }) => {
  const control = await open(page, { installed: true });
  await call(page, "openMarketplace");
  const disable = page.locator(".extension-details").getByRole("button", { name: "Disable", exact: true });
  await disable.click();
  await expect.poll(() => control.requests.filter(request => request.route === "rpc:extensions.disable").length).toBe(1);
  await capture(page, "extension-marketplace-pending");
  await expect(disable).toBeDisabled();
  await expect(page.locator(".extension-details").getByRole("button", { name: "Uninstall", exact: true })).toBeDisabled();
  control.finishManagement();
  await expect(disable).toBeEnabled();
});
