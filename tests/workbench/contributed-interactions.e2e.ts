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
  const folder = page.getByRole("button", { name: "Resource folder" });
  const first = page.getByRole("button", { name: "First resource" });
  await folder.focus();
  await page.keyboard.press("ArrowDown");
  await expect(first).toBeFocused({ timeout: 2500 });
  await page.keyboard.press("Home");
  await expect(folder).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("button", { name: "Child resource" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("button", { name: "Child resource" })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(folder).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("button", { name: "Child resource" })).toHaveCount(0);
  await page.keyboard.press("End");
  await expect(page.locator('[data-tree-node="long"]')).toBeFocused();
});

test("extension trees do not show empty welcome actions while loading", async ({ page }) => {
  await open(page, "tree-loading");
  await expect(page.getByRole("button", { name: "Create resource" })).toHaveCount(0, { timeout: 2500 });
  await expect(page.getByRole("status")).toHaveText("Loading resources…");
  await page.evaluate(async () => (await import("/tests/contributed-interactions.fixture.ts")).finishTreeLoading());
  await expect(page.getByRole("button", { name: "Resource folder" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);
});

test("extension tree command failures remain visible beside their resources", async ({ page }) => {
  await open(page, "tree-error");
  await page.getByRole("button", { name: "First resource" }).click();
  await expect(page.getByRole("alert")).toContainText("could not open this resource", { timeout: 2500 });
});

test("truncated extension tree labels remain readable on hover", async ({ page }) => {
  await open(page, "tree");
  const row = page.locator('[data-tree-node="long"]');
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
