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

for (const kind of ["binary", "large"]) {
  test(`a ${kind} text-editor placeholder can retry a corrected file`, async ({ page }, testInfo) => {
    const root = testInfo.outputPath("files");
    await open(page, root, "file", kind);
    await expect(page.locator(".file-editor-placeholder")).toContainText(kind === "binary" ? "Binary file" : "too large");
    const retry = page.locator(".file-editor-placeholder").getByRole("button", { name: "Retry", exact: true });
    await evidence(page, `${kind}-retry`);
    if (baseline) { await expect(retry).toHaveCount(0); return; }
    await expect(retry).toBeVisible();
    await page.evaluate(async ({ fixture, root }) => (await import(fixture)).correct(root), { fixture, root });
    await retry.click();
    await expect(page.locator(".file-editor-monaco .view-lines")).toContainText("Recovered text content");
  });
}

test("a comparison announces deletion of its original file", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  await open(page, root, "diff");
  await page.evaluate(async ({ fixture, root }) => (await import(fixture)).deleteOriginal(root), { fixture, root });
  await expect.poll(() => page.evaluate(async ({ fixture, root }) => (await import(fixture)).documentState(root, "before").deleted, { fixture, root })).toBe(true);
  const warning = page.getByText("Original file was deleted on disk.", { exact: true });
  if (baseline) await expect(warning).toHaveCount(0);
  else {
    await expect(warning).toBeVisible();
  }
  await evidence(page, "original-deleted");
  if (!baseline) {
    await page.locator(".diff-editor-banner").getByRole("button", { name: "Reload", exact: true }).click();
    await expect(warning).toHaveCount(0);
  }
});

test("a dirty comparison has a save action that returns typing focus", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  await open(page, root, "diff");
  const input = page.locator(".modified-in-monaco-diff-editor").getByRole("textbox");
  await input.focus();
  await page.keyboard.insertText("Local change ");
  await evidence(page, "diff-save");
  const save = page.locator(".diff-editor-statusbar").getByRole("button", { name: /^Save/ });
  if (baseline) { await expect(save).toHaveCount(0); return; }
  await save.click();
  await expect(save).toHaveCount(0);
  await expect(input).toBeFocused();
  expect(await page.evaluate(async (fixture) => (await import(fixture)).saved(), fixture)).toContain("Local change ");
});

test("the text editor applies the configured block cursor", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  await open(page, root);
  await expect(page.locator(".file-editor-monaco .view-lines")).toContainText("Second line");
  await page.evaluate(async (fixture) => (await import(fixture)).blockCursor(), fixture);
  await page.waitForTimeout(150);
  await evidence(page, "block-cursor");
  await expect.poll(() => page.evaluate(async (fixture) => (await import(fixture)).cursorStyle(), fixture)).toBe(baseline ? 1 : 2);
});

test("the comparison applies the configured block cursor", async ({ page }, testInfo) => {
  await open(page, testInfo.outputPath("files"), "diff");
  await page.evaluate(async (fixture) => (await import(fixture)).blockCursor(), fixture);
  await expect.poll(() => page.evaluate(async (fixture) => (await import(fixture)).cursorStyle(), fixture)).toBe(baseline ? 1 : 2);
});
