import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

const fixture = "/tests/editor-next-ux.fixture.ts";
const baseline = process.env.EDITOR_NEXT_BASELINE === "1";
test.setTimeout(90_000);

async function open(page: Page, root: string, kind = "file", unavailable?: string) {
  await page.goto("/tests/editor-next-ux.fixture.html");
  await page.evaluate(async ({ fixture, root, kind, unavailable }) => (await import(fixture)).open(root, kind, unavailable), { fixture, root, kind, unavailable });
  await expect.poll(() => page.evaluate(async ({ fixture, root }) => (await import(fixture)).documentState(root).loading, { fixture, root }), { timeout: 30_000 }).toBe(false);
  if (kind === "diff") {
    await expect(page.locator(".monaco-diff-editor")).toBeVisible();
    await page.evaluate(async (fixture) => (await import(fixture)).ready(), fixture);
  }
}

async function evidence(page: Page, name: string) {
  if (process.env.EDITOR_NEXT_EVIDENCE) await page.screenshot({ path: join(process.env.EDITOR_NEXT_EVIDENCE, `${name}-${baseline ? "before" : "after"}.png`) });
}

test("existing breakpoints can be removed after switching to an unsupported language", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  await open(page, root);
  await page.evaluate(async ({ fixture, root }) => {
    const api = await import(fixture);
    api.breakpoint(root);
    api.unsupportedLanguage(root);
  }, { fixture, root });
  const glyph = page.locator(".harness-breakpoint");
  await expect(glyph).toBeVisible();
  await glyph.click();
  await evidence(page, "breakpoint-remove");
  await expect.poll(() => page.evaluate(async (fixture) => (await import(fixture)).breakpointCount(), fixture)).toBe(baseline ? 1 : 0);
});

test("a breakpoint hover includes its condition hit count and log message", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  await open(page, root);
  await page.evaluate(async ({ fixture, root }) => (await import(fixture)).breakpoint(root, true), { fixture, root });
  await page.locator(".harness-breakpoint").hover();
  const hover = page.locator(".monaco-hover").filter({ visible: true });
  await expect(hover).toContainText("line 2");
  await evidence(page, "breakpoint-details");
  if (baseline) { await expect(hover).not.toContainText("count > 3"); return; }
  await expect(hover).toContainText("count > 3");
  await expect(hover).toContainText("Hit count: 4");
  await expect(hover).toContainText("count={count}");
});
