import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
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
  let released = !delay;
  let sendSnapshot: (() => void) | undefined;
  let current = plugin;
  await page.routeWebSocket(url => url.pathname === "/api/transport/ws", socket => {
    const server = socket.connectToServer();
    let streamId: string | undefined;
    socket.onMessage(raw => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:open" && frame.route === "stream:state-sync:extensions.extensions") streamId = frame.id;
      server.send(raw);
    });
    server.onMessage(raw => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:data" && frame.id === streamId && frame.data.type === "snapshot") {
        sendSnapshot = () => {
          frame.data.snapshot.value = [current];
          socket.send(stringifyJsonFrame(frame));
        };
        if (released) sendSnapshot();
      } else socket.send(raw);
    });
  });
  return {
    ready: () => !!sendSnapshot,
    release() { released = true; sendSnapshot?.(); },
    update(next: Partial<typeof plugin>) { current = { ...current, ...next }; sendSnapshot?.(); },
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

test("extension details distinguish pending plugin sync from unavailable extensions", async ({ page }) => {
  const state = await routePlugins(page, true);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/scm-extensions-ux100.fixture.ts")).openPlugin());
  await expect.poll(state.ready, { timeout: 30000 }).toBe(true);
  await evidence(page, "extension-details-loading");
  await expect(page.locator(".extension-details").getByRole("status")).toHaveText("Loading extension details…");
  state.release();
  await expect(page.getByRole("heading", { name: "Audit Extension", exact: true })).toBeVisible();
});

for (const surface of ["row", "details"]) test(`extension ${surface} primary action errors are reported to the user`, async ({ page }) => {
  await routePlugins(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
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
  if (action === "resource") await page.locator(".scm-resource-item").click();
  else await page.getByRole("textbox", { name: "Commit message for Keyboard Repository", exact: true }).press("ControlOrMeta+Enter");
  await evidence(page, `scm-${action}-error`);
  await expect(page.getByText(action === "resource" ? "Changes could not be opened" : "Commit rejected: authentication required", { exact: true })).toBeVisible();
});

test("extension details tab titles follow updated extension names", async ({ page }) => {
  const state = await routePlugins(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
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
