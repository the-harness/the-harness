import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test } from "./fixtures.ts";

test("starts the Extensions workbench and its connection after owner sign-in", async ({ context, page }) => {
  await context.clearCookies();
  const errors: Error[] = [];
  const connections: string[] = [];
  page.on("pageerror", (error) => errors.push(error));
  page.on("websocket", (socket) => connections.push(new URL(socket.url()).pathname));
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    let pluginsStreamId: string | undefined;
    socket.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (
        frame.type === "stream:open" &&
        frame.path === "/@scope/harness%3Aextensions/stream/state-sync:extensions.extensions"
      ) {
        pluginsStreamId = frame.id;
      }
      server.send(raw);
    });
    server.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.type !== "stream:data" || frame.id !== pluginsStreamId || frame.data.type !== "snapshot") {
        socket.send(raw);
        return;
      }
      frame.data.snapshot.value = [{
        id: "fixture-plugin", name: "Fixture Plugin", version: "1.0.0", activeVersion: "1.0.0",
        source: { $variants: ["harness:extensions-npm:source"], spec: "fixture-plugin" },
        enabled: true, state: "enabled",
      }];
      socket.send(stringifyJsonFrame(frame));
    });
  });
  await page.goto("/");
  await page.getByLabel("Password", { exact: true }).fill(process.env.HARNESS_PASSWORD!);
  expect(connections).not.toContain("/api/transport/ws");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const activity = page.getByRole("button", { name: "Extensions", exact: true });
  await expect(activity.locator(".i-codicon-extensions")).toHaveCSS("mask-image", /url\(.+image\/svg\+xml/);
  await activity.click();
  const actions = page.getByRole("button", { name: "Extensions Actions" });
  await expect(actions.locator(".i-codicon-ellipsis")).toHaveCSS("mask-image", /url\(.+image\/svg\+xml/);
  await actions.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Install from npm…" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(actions).toBeFocused();
  const entry = page.getByRole("button", { name: "Open details for Fixture Plugin" });
  await entry.click();
  await expect(entry).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("heading", { name: "Fixture Plugin" })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search extensions" })).toBeVisible();
  await expect.poll(() => connections).toContain("/api/transport/ws");
  expect(errors).toEqual([]);
});

test("enabled contributions and their docked layout survive a reload", async ({ page }, testInfo) => {
  const directory = testInfo.outputPath("extension-fixture");
  const name = "Persistent Test Plugin";
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({
    name: `harness-layout-${randomUUID()}`,
    displayName: name,
    type: "module",
    version: "1.0.0",
    main: "./plugin.js",
  }));
  await writeFile(join(directory, "plugin.js"), "export function setup() {}\n");

  await page.goto("/");
  await page.getByRole("button", { name: "Extensions", exact: true }).click();
  await page.getByRole("button", { name: "Extensions Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Install from Folder…", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Install Extension from Folder", exact: true });
  await expect(picker.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
  await picker.getByRole("combobox", { name: "Path", exact: true }).fill(directory);
  await picker.getByRole("option", { name: "extension-fixture", exact: true }).click();
  await picker.getByRole("button", { name: "Install", exact: true }).click();

  const entry = page.getByRole("button", { name: `Open details for ${name}`, exact: true });
  const management = page.getByRole("group", { name: "Extension management", exact: true });
  await expect(entry).toBeVisible();
  await expect(management.getByRole("button", { name: "Disable", exact: true })).toBeVisible();
  await page.getByRole("button", { name: `Close ${name}`, exact: true }).click();
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(localStorage.getItem("harness:core:ui-primary-sidebar") ?? "{}").active?.[0],
  )).toBe("extensions");

  await page.reload();
  await expect(page.getByRole("region", { name: "Extensions", exact: true })).toBeVisible();
  await entry.click();
  await management.getByRole("button", { name: "Disable", exact: true }).click();
  await expect(management.getByRole("button", { name: "Enable", exact: true })).toBeVisible();
  await management.getByRole("button", { name: "Uninstall", exact: true }).click();
  await expect(entry).toHaveCount(0);
});

test("keeps a replacement extension registered under the same id when the previous registration is disposed", async ({
  page,
}) => {
  await page.goto("/");
  const result = await page.evaluate(async (moduleUrl) => {
    const { Scope, UiSecondarySidebarService, UiStorageService, effectScope, workbenchServices } = (await import(
      moduleUrl
    )) as typeof import("../../apps/web/tests/workbench.fixture.ts");
    const scope = Scope.createRoot();
    scope.provideAll([UiStorageService, ...workbenchServices]);
    const secondarySidebar = scope.get(UiSecondarySidebarService);
    const initialPanels = secondarySidebar.panels().map((panel) => panel.id);
    const firstScope = effectScope();
    firstScope.run(() => {
      secondarySidebar.usePanel({
        id: "custom",
        title: "First",
        icon: "i-codicon-file",
        component: {},
      });
    });
    const secondScope = effectScope();
    secondScope.run(() => {
      secondarySidebar.usePanel({
        id: "custom",
        title: "Second",
        icon: "i-codicon-file",
        component: {},
      });
    });
    firstScope.stop();
    const panels = secondarySidebar.panels().map((panel) => ({ id: panel.id, title: panel.title }));
    secondScope.stop();
    scope.dispose();
    return { initialPanels, panels };
  }, "/tests/workbench.fixture.ts");
  expect(result.panels).toEqual([
    ...result.initialPanels.map((id) => expect.objectContaining({ id })),
    { id: "custom", title: "Second" },
  ]);
});
