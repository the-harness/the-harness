import { extensionSnapshots } from "../helpers/extension-snapshots.ts";
import { parseJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

async function evidence(page: Page, name: string) {
  if (process.env.HARNESS_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.HARNESS_EVIDENCE_DIR}/${name}.png`, animations: "disabled" });
}

const plugin = {
  id: "audit.ux100", name: "Audit Extension", version: "1.0.0", activeVersion: "1.0.0",
  description: "Extension management actions", enabled: true, state: "enabled",
  source: { $variants: ["harness:extensions:folder"], path: "/workspace/extensions/tools" },
};

async function routePlugins(page: Page, delay = false) {
  let current = plugin;
  const snapshots = extensionSnapshots(() => [current], delay);
  await page.routeWebSocket(url => url.pathname === "/api/transport/ws", socket => {
    const server = socket.connectToServer();
    socket.onMessage(raw => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:open" && frame.route === "stream:state-sync:extensions.extensions") {
        return snapshots.subscribe(socket, frame.id);
      }
      server.send(raw);
    });
    server.onMessage(raw => socket.send(raw));
  });
  return {
    ready: snapshots.ready,
    release: snapshots.publish,
    update(next: Partial<typeof plugin>) { current = { ...current, ...next }; snapshots.publish(); },
  };
}

for (const key of ["Enter", "Space"]) test(`SCM provider ${key} activation anchors the menu below its title`, async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/scm-extensions-ux100.fixture.ts")).installScm());
  const header = page.locator(".scm-header");
  await header.focus();
  await header.press(key);
  const item = page.getByRole("menuitem", { name: "Submit Message", exact: true });
  await expect(item).toBeVisible();
  await evidence(page, `scm-keyboard-${key.toLowerCase()}`);
  const bounds = await header.boundingBox();
  const menu = await page.getByRole("menu", { name: "Source Control actions", exact: true }).boundingBox();
  expect(menu!.y).toBeGreaterThanOrEqual(bounds!.y + bounds!.height - 1);
  await expect(item).toBeFocused();
});

async function openExtensionWorkspace(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
  // A tab opened before session restoration can belong to the previous workspace.
  const sessions = page.getByRole("tree", { name: "Sessions", exact: true });
  const draft = sessions.getByRole("treeitem", { name: "New session", exact: true }).first();
  await draft.click();
  await expect(draft).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("textbox", { name: "Message Harness", exact: true })).toBeFocused();
}

test("extension details distinguish pending plugin sync from unavailable extensions", async ({ page }) => {
  const state = await routePlugins(page, true);
  await openExtensionWorkspace(page);
  await page.evaluate(async () => (await import("/tests/scm-extensions-ux100.fixture.ts")).openPlugin());
  await expect.poll(state.ready, { timeout: 30000 }).toBe(true);
  await evidence(page, "extension-details-loading");
  await expect(page.locator(".extension-details").getByRole("status")).toHaveText("Loading extension details…");
  state.release();
  await expect(page.getByRole("heading", { name: "Audit Extension", exact: true })).toBeVisible();
});

for (const surface of ["row", "details"]) test(`extension ${surface} primary action errors are reported to the user`, async ({ page }) => {
  await routePlugins(page);
  await openExtensionWorkspace(page);
  await page.evaluate(async () => (await import("/tests/scm-extensions-ux100.fixture.ts")).installFailingAction());
  await page.getByRole("button", { name: "Extensions", exact: true }).click();
  if (surface === "details") await page.evaluate(async () => (await import("/tests/scm-extensions-ux100.fixture.ts")).openPlugin());
  const area = page.locator(surface === "row" ? ".extension-row" : ".extension-details");
  await area.getByRole("button", { name: "Inspect Extension", exact: true }).click();
  await evidence(page, `extension-${surface}-action-error`);
  await expect(page.getByText("Extension inspection failed", { exact: true })).toBeVisible();
});

for (const action of ["resource", "commit"]) test(`SCM ${action} command failures are visible to the user`, async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/scm-extensions-ux100.fixture.ts")).installScm(true));
  if (action === "resource") await page.locator(".scm-provider").getByRole("treeitem", { level: 2 }).click();
  else await page.getByRole("textbox", { name: "Commit message for Keyboard Repository", exact: true }).press("ControlOrMeta+Enter");
  await evidence(page, `scm-${action}-error`);
  await expect(page.getByText(action === "resource" ? "Changes could not be opened" : "Commit rejected: authentication required", { exact: true })).toBeVisible();
});

test("extension details tab titles follow updated extension names", async ({ page }) => {
  const state = await routePlugins(page);
  await openExtensionWorkspace(page);
  await page.evaluate(async () => (await import("/tests/scm-extensions-ux100.fixture.ts")).openPlugin());
  await expect(page.getByRole("heading", { name: "Audit Extension", exact: true })).toBeVisible();
  state.update({ name: "Renamed Extension" });
  await expect(page.getByRole("heading", { name: "Renamed Extension", exact: true })).toBeVisible();
  await evidence(page, "extension-tab-title");
  await expect(page.getByRole("tab", { name: "Renamed Extension", exact: true })).toBeVisible();
});

test("SCM pointer context menus retain the pointer anchor", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/scm-extensions-ux100.fixture.ts")).installScm());
  const header = page.locator(".scm-header");
  const bounds = (await header.boundingBox())!;
  await header.click({ button: "right", position: { x: 80, y: 7 } });
  const menu = page.getByRole("menu", { name: "Source Control actions", exact: true });
  await expect(menu).toBeVisible();
  const actual = (await menu.boundingBox())!;
  expect(Math.abs(actual.y - (bounds.y + 7))).toBeLessThan(3);
});
