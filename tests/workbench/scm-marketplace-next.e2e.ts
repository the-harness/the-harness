import { extensionSnapshots } from "../helpers/extension-snapshots.ts";
import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

async function evidence(page: Page, name: string) {
  if (process.env.HARNESS_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.HARNESS_EVIDENCE_DIR}/${name}.png`, animations: "disabled" });
}

const entries = ["Alpha Tools", "Beta Tools"].map((name, index) => ({
  id: index ? "beta" : "alpha", displayName: name, source: `https://catalog.test/${index ? "beta" : "alpha"}`, version: "1.0.0",
}));
const installed = entries.map(entry => ({
  id: `kimi:${entry.id}`, name: entry.displayName, version: "1.0.0", activeVersion: "1.0.0", enabled: true, state: "enabled",
  source: { $variants: ["harness:kimi-plugins:source"], location: entry.source },
}));

async function openMarketplace(page: Page, options: { delayPlugins?: boolean; installed?: boolean } = {}) {
  const snapshots = extensionSnapshots(() => options.installed || options.delayPlugins ? installed : [], options.delayPlugins);
  let sendConfig: ((url: string) => void) | undefined;
  let changedCatalog = false;
  let heldCatalog: (() => void) | undefined;
  let installCalls = 0;
  let rejectInstall: (() => void) | undefined;
  await page.routeWebSocket(url => url.pathname === "/api/transport/ws", socket => {
    const server = socket.connectToServer();
    socket.onMessage(raw => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:open" && frame.route === "stream:state-sync:extensions.extensions") {
        return snapshots.subscribe(socket, frame.id);
      }
      if (frame.type === "stream:open" && frame.route === "stream:state-sync:kimiPlugins.marketplaceConfig") {
        sendConfig = url => socket.send(stringifyJsonFrame({ type: "stream:data", id: frame.id,
          data: { type: "snapshot", snapshot: { value: { marketplaceUrl: url, autoUpdate: true } } } }));
        sendConfig("https://catalog.test");
        return;
      }
      if (frame.type === "request" && frame.route === "rpc:kimiPlugins.listMarketplace") {
        const reply = () => socket.send(stringifyJsonFrame({ type: "response", id: frame.id, ok: true,
          result: changedCatalog ? [{ ...entries[0], displayName: "Replacement Tools", source: "https://replacement.test/alpha" }] : entries }));
        if (changedCatalog) heldCatalog = reply;
        else reply();
        return;
      }
      if (frame.type === "request" && frame.route === "rpc:extensions.install") {
        installCalls++;
        rejectInstall = () => socket.send(stringifyJsonFrame({ type: "response", id: frame.id, ok: false,
          error: { message: "Installation failed: catalog unreachable" } }));
        return;
      }
      server.send(raw);
    });
    server.onMessage(raw => socket.send(raw));
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Extensions", exact: true }).click();
  if (!options.installed) {
    const marketplacePane = page.locator("details", { has: page.locator("summary", { hasText: "Kimi Marketplace" }) });
    await expect(marketplacePane).not.toHaveAttribute("open", "");
    await marketplacePane.locator("summary").click();
  }
  await expect(page.getByRole("button", { name: "Open details for Alpha Tools", exact: true }).last()).toBeVisible();
  return {
    releasePlugins: snapshots.publish,
    pluginSnapshotReady: snapshots.ready,
    async switchCatalog() {
      await expect.poll(() => !!sendConfig).toBe(true);
      changedCatalog = true;
      sendConfig!("https://replacement.test");
      await expect.poll(() => !!heldCatalog).toBe(true);
    },
    releaseCatalog() { heldCatalog?.(); },
    failInstall() { rejectInstall?.(); },
    installCalls: () => installCalls,
  };
}

test("SCM resource and group rows support directional keyboard navigation", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/scm-marketplace-next.fixture.ts")).installScm());
  const tree = page.locator(".scm-provider").getByRole("tree");
  const group = tree.getByRole("treeitem", { level: 1 });
  const resources = tree.getByRole("treeitem", { level: 2 });
  await tree.focus();
  await expect(group).toHaveClass(/focused/);
  await tree.press("ArrowDown");
  await evidence(page, "scm-arrow-navigation");
  await expect(resources.first()).toHaveClass(/focused/);
  await tree.press("End");
  await expect(resources.last()).toHaveClass(/focused/);
  await tree.press("Home");
  await expect(group).toHaveClass(/focused/);
  await tree.press("ArrowUp");
  await expect(page.locator(".scm-header")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(tree).toBeFocused();
  await tree.press("ArrowLeft");
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await tree.press("ArrowRight");
  await expect(group).toHaveAttribute("aria-expanded", "true");
  await tree.press("ArrowRight");
  await expect(resources.first()).toHaveClass(/focused/);
  await tree.press("ArrowLeft");
  await expect(group).toHaveClass(/focused/);
  await expect.poll(() => page.evaluate(async () => (await import("/tests/scm-marketplace-next.fixture.ts")).openCount())).toBe(0);
});

test("installed extension rows support directional keyboard navigation", async ({ page }) => {
  await openMarketplace(page, { installed: true });
  const list = page.locator(".extension-list").first();
  const rows = list.locator(".extension-row-target");
  await rows.first().focus();
  await rows.first().press("ArrowDown");
  await evidence(page, "extension-arrow-navigation");
  await expect(rows.last()).toBeFocused();
  await rows.last().press("Home");
  await expect(rows.first()).toBeFocused();
  await rows.first().press("End");
  await expect(rows.last()).toBeFocused();
  await rows.last().press("ArrowUp");
  await expect(rows.first()).toBeFocused();
  await expect(page.locator(".extension-details")).toHaveCount(0);
});

test("marketplace waits for installed extensions before offering installation", async ({ page }) => {
  const state = await openMarketplace(page, { delayPlugins: true });
  await expect.poll(state.pluginSnapshotReady).toBe(true);
  const row = page.getByRole("listitem").filter({
    has: page.getByRole("button", { name: "Open details for Alpha Tools", exact: true }),
  });
  await evidence(page, "marketplace-pending-installed-state");
  await expect(row.getByRole("button", { name: "Loading…", exact: true })).toBeDisabled();
  await row.getByRole("button", { name: "Open details for Alpha Tools", exact: true }).click();
  await expect(page.locator(".extension-details").getByRole("button", { name: "Loading…", exact: true })).toBeDisabled();
  state.releasePlugins();
  await expect(page.locator(".extension-details").getByRole("button", { name: "Disable", exact: true })).toBeEnabled();
  expect(state.installCalls()).toBe(0);
});

test("switching marketplace catalog hides old install targets until the new catalog loads", async ({ page }) => {
  const state = await openMarketplace(page);
  await state.switchCatalog();
  await evidence(page, "marketplace-source-change");
  await expect(page.getByRole("button", { name: "Open details for Alpha Tools", exact: true })).toHaveCount(0);
  await expect(page.getByText("Loading Kimi Marketplace…", { exact: true })).toBeVisible();
  state.releaseCatalog();
  await expect(page.getByRole("button", { name: "Open details for Replacement Tools", exact: true })).toBeVisible();
});

test("marketplace list and details share installation progress", async ({ page }) => {
  const state = await openMarketplace(page);
  const row = page.getByRole("listitem").filter({
    has: page.getByRole("button", { name: "Open details for Alpha Tools", exact: true }),
  });
  await row.getByRole("button", { name: "Install", exact: true }).click();
  await expect.poll(state.installCalls).toBe(1);
  await row.getByRole("button", { name: "Open details for Alpha Tools", exact: true }).click();
  const details = page.locator(".extension-details");
  await expect(details.getByRole("heading", { name: "Alpha Tools", exact: true })).toBeVisible();
  await evidence(page, "marketplace-shared-install-progress");
  await expect(details.getByRole("button", { name: "Installing…", exact: true })).toBeDisabled();
  await page.setViewportSize({ width: 760, height: 900 });
  await evidence(page, "marketplace-shared-install-progress-narrow");
  await expect(details.getByRole("button", { name: "Installing…", exact: true })).toBeDisabled();
  await expect.poll(() => details.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(state.installCalls()).toBe(1);
  state.failInstall();
  await expect(details.getByRole("button", { name: "Install", exact: true })).toBeEnabled();
  await expect(row.getByRole("button", { name: "Install", exact: true })).toBeEnabled();
  await expect(page.getByText("Installation failed: catalog unreachable", { exact: true })).toBeVisible();
});
