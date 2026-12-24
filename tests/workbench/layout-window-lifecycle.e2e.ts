import { mkdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const stage = process.env.LAYOUT_WINDOW_STAGE ?? "after";
const output = new URL("../../temp/artifacts/layout-windows/", import.meta.url).pathname;
mkdirSync(output, { recursive: true });
test.setTimeout(90_000);

async function openFileEditor(page: Page, name: string) {
  await page.getByRole("tree", { name: "Explorer", exact: true })
    .getByRole("treeitem", { name, exact: true })
    .click();
  await expect(page.getByRole("tab", { name, exact: true })).toBeVisible();
}

test("page hide flushes a recent editor layout before reload", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("layout-pagehide");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "recent.txt"), "Recent layout file");
  await page.clock.install();
  await page.goto("/");
  await waitForWorkbench(page);
  const workspace = await page.evaluate(async (root) =>
    (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(root), root);
  try {
    await page.clock.runFor(500);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
    await openFileEditor(page, "recent.txt");
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await page.reload();
    await page.clock.resume();
    await waitForWorkbench(page);
    await page.screenshot({ path: `${output}recent-layout-${stage}.png`, animations: "disabled" });
    await expect(page.getByRole("tab", { name: "recent.txt", exact: true })).toBeVisible();
  } finally {
    await page.evaluate(async (created) =>
      (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(created), workspace);
  }
});

test("an unchanged window preserves the layout saved by a peer on page hide", async ({ page, context }, testInfo) => {
  const root = testInfo.outputPath("layout-peer");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "peer.txt"), "Peer layout file");
  await page.goto("/");
  await waitForWorkbench(page);
  const workspace = await page.evaluate(async (root) =>
    (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(root), root);
  await page.waitForTimeout(350);
  const peer = await context.newPage();
  try {
    await peer.goto("/");
    await waitForWorkbench(peer);
    await openFileEditor(peer, "peer.txt");
    await expect.poll(() => peer.evaluate(() => {
      const activeId = JSON.parse(localStorage.getItem("harness:core:ui-workspace:local") ?? "{}").activeWorkspaceId ?? "default";
      const layout = JSON.parse(localStorage.getItem(`harness:workspace:${activeId}:core:ui-workbench:editor-layout`) ?? "{}");
      return Object.values<{ title?: string }>(layout.editor?.panels ?? {}).some((panel) => panel.title === "peer.txt");
    })).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await page.reload();
    await waitForWorkbench(page);
    await expect(page.getByRole("tab", { name: "peer.txt", exact: true })).toBeVisible();
  } finally {
    await peer.close();
    await page.evaluate(async (created) =>
      (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(created), workspace);
  }
});

test("window blur clears a passive sash hover highlight", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const sash = page.locator(".dv-sash").first();
  await expect(sash).toBeVisible();
  const bounds = (await sash.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 150);
  await expect(sash).toHaveClass(/dv-sash-hover/);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.screenshot({ path: `${output}sash-blur-${stage}.png`, animations: "disabled" });
  await expect(sash).not.toHaveClass(/dv-sash-hover/);
  await expect(sash).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

test("window blur cancels a pending sash hover timer", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const sash = page.locator(".dv-sash").first();
  await expect(sash).toBeVisible();
  const bounds = (await sash.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 150);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.waitForTimeout(400);
  await expect(sash).not.toHaveClass(/dv-sash-hover/);
});

test("window blur ends sash dragging and releases its cursor", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const sash = page.locator(".dv-sash").first();
  await expect(sash).toBeVisible();
  const bounds = (await sash.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 150);
  await page.mouse.down();
  await expect(sash).toHaveClass(/dv-sash-active/);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(sash).not.toHaveClass(/dv-sash-active|dv-sash-hover/);
  await expect(page.locator(".dock-container")).not.toHaveClass(/dv-sash-dragging/);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).cursor)).toBe("auto");
  await page.mouse.up();
});
