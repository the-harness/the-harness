import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(30_000);
test.use({ viewport: { width: 1440, height: 900 } });
test.afterEach(async ({ page }, info) => {
  const directory = resolve("temp/artifacts/web-ux-dec08/ux100-contributions");
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${info.title.replace(/\W+/g, "-")}-${process.env.UX_EVIDENCE_PHASE ?? "after"}.png` });
});
async function open(page: Page, scenario: string) {
  await page.goto(`/tests/contributed-interactions.fixture.html?scenario=${scenario}`);
  await expect(page.locator("#app[data-v-app]")).toBeVisible();
}

test("extension trees support directional keyboard navigation", async ({ page }) => {
  await open(page, "tree");
  const tree = page.getByRole("tree");
  const folder = tree.getByRole("treeitem", { name: "Resource folder" });
  const first = tree.getByRole("treeitem", { name: "First resource" });
  const child = tree.getByRole("treeitem", { name: "Child resource" });
  await tree.focus();
  await expect(folder).toHaveClass(/focused/);
  await tree.press("ArrowDown");
  await expect(first).toHaveClass(/focused/);
  await tree.press("Home");
  await expect(folder).toHaveClass(/focused/);
  await tree.press("ArrowRight");
  await expect(child).toBeVisible();
  await tree.press("ArrowRight");
  await expect(child).toHaveClass(/focused/);
  await tree.press("ArrowLeft");
  await expect(folder).toHaveClass(/focused/);
  await tree.press("ArrowLeft");
  await expect(child).toHaveCount(0);
  await tree.press("End");
  await expect(tree.locator('[data-id="long"]')).toHaveClass(/focused/);
  await expect(tree).toBeFocused();
});

test("extension trees do not show empty welcome actions while loading", async ({ page }) => {
  await open(page, "tree-loading");
  await expect(page.getByRole("button", { name: "Create resource" })).toHaveCount(0, { timeout: 2500 });
  await expect(page.getByRole("status")).toHaveText("Loading resources…");
  await page.evaluate(async () => (await import("/tests/contributed-interactions.fixture.ts")).finishTreeLoading());
  await expect(page.getByRole("treeitem", { name: "Resource folder" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);
});

test("extension tree command failures remain visible beside their resources", async ({ page }) => {
  await open(page, "tree-error");
  const row = page.getByRole("treeitem", { name: "First resource" });
  await row.click();
  await expect(page.getByRole("alert")).toContainText("could not open this resource", { timeout: 2500 });
  await row.click();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("truncated extension tree labels remain readable on hover", async ({ page }) => {
  await open(page, "tree");
  const row = page.locator('[data-id="long"] .vc-tree-label-container');
  await row.hover();
  await expect(row).toHaveAttribute("title", "ExtensionResourceWithAnUnusuallyLongNameThatNeedsToRemainReadableOnHover", { timeout: 2500 });
});

test("welcome command failures provide feedback in the contributed view", async ({ page }) => {
  await open(page, "welcome-error");
  await page.getByRole("button", { name: "Initialize resources" }).click();
  await expect(page.getByRole("alert")).toContainText("could not initialize resources", { timeout: 2500 });
});

test("removing a comment does not replay an older comment focus request", async ({ page }) => {
  await open(page, "comment-focus");
  for (const handle of [1, 2]) {
    await page.evaluate(async handle => (await import("/tests/contributed-interactions.fixture.ts")).focusComment(handle), handle);
    await expect(page.locator(`[data-comment-thread="${handle}"] textarea`)).toBeFocused();
  }
  const input = page.getByRole("textbox", { name: "Other input" });
  await input.fill("Keep this focus");
  await page.evaluate(async () => (await import("/tests/contributed-interactions.fixture.ts")).removeLatestComment());
  await expect(input).toBeFocused({ timeout: 2500 });
});

test("webview host API initializes with script-src-elem CSP", async ({ page }) => {
  await open(page, "webview-csp");
  await expect(page.frameLocator("iframe").locator("output")).toHaveText("Extension API ready", { timeout: 2500 });
});

test("a contributed tree keeps expansion across sibling visibility changes and reopens on focus", async ({ page }) => {
  await open(page, "container-order");
  const tree = page.getByRole("tree");
  const header = page.getByRole("button", { name: "Extension resources" });
  const child = tree.getByRole("treeitem", { name: "Child resource" });
  await tree.getByRole("treeitem", { name: "Resource folder" }).click();
  await expect(child).toBeVisible();
  const togglePreview = () => page.evaluate(async () =>
    (await import("/tests/contributed-interactions.fixture.ts")).togglePreview(),
  );
  await togglePreview();
  await expect(header).toHaveCount(0);
  await expect(child).toBeVisible();
  await togglePreview();
  await header.click();
  await expect(tree).toHaveCount(0);
  await page.evaluate(async () => (await import("/tests/contributed-interactions.fixture.ts")).focusTree());
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await expect(child).toBeVisible();
  await expect(tree).toBeFocused();
});

test("contributed containers preserve declared view order", async ({ page }) => {
  await open(page, "container-order");
  const preview = await page.locator(".extension-webview-section").boundingBox();
  const resources = await page.locator(".ext-tree-section").boundingBox();
  expect(preview!.y).toBeLessThan(resources!.y);
});

test("contributed webview headings show the live extension title", async ({ page }) => {
  await open(page, "container-title");
  await expect(page.locator(".extension-section-header")).toHaveText("Current extension preview", { timeout: 2500 });
});

test("long contributed section titles stay inside their container", async ({ page }) => {
  await open(page, "container-overflow");
  expect(await page.locator(".extension-view-container").evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
});
