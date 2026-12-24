import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

const fixture = "/tests/editor-dec09.fixture.ts";
const baseline = process.env.EDITOR_DEC09_BASELINE === "1";
test.setTimeout(90_000);

async function open(page: Page, root: string, kind = "file", content = "Current content\n  second line\n") {
  await page.goto("/tests/editor-dec09.fixture.html");
  await page.evaluate(async ({ fixture, root, kind, content }) => (await import(fixture)).open(root, kind, content), { fixture, root, kind, content });
  await expect(page.locator(kind === "file" ? ".file-editor-monaco .view-lines" : ".modified-in-monaco-diff-editor .view-lines")).toContainText("Current", { timeout: 30_000 });
  if (kind === "diff") await page.evaluate(async fixture => (await import(fixture)).ready(), fixture);
}
async function state(page: Page, root: string) {
  return page.evaluate(async ({ fixture, root }) => (await import(fixture)).state(root), { fixture, root });
}
async function configure(page: Page, options: Record<string, unknown>) {
  await page.evaluate(async ({ fixture, options }) => (await import(fixture)).configure(options), { fixture, options });
}
async function option(page: Page, name: string) {
  return page.evaluate(async ({ fixture, name }) => (await import(fixture)).editorState(name), { fixture, name });
}
async function evidence(page: Page, name: string) {
  if (process.env.EDITOR_DEC09_EVIDENCE) await page.screenshot({ path: join(process.env.EDITOR_DEC09_EVIDENCE, `${name}-${baseline ? "before" : "after"}.png`) });
}

for (const kind of ["file", "diff"]) {
  test(`${kind} editor honors configured wrap columns and restores the default`, async ({ page }, info) => {
    await open(page, info.outputPath("files"), kind, `Current ${"word ".repeat(55)}\n`);
    await configure(page, { wordWrap: "wordWrapColumn", wordWrapColumn: 24 });
    await expect.poll(async () => (await option(page, "wrappingInfo")).wrappingColumn).toBe(baseline ? 80 : 24);
    await evidence(page, `${kind}-wrap-column`);
    if (!baseline) {
      await configure(page, { wordWrap: "wordWrapColumn" });
      await expect.poll(async () => (await option(page, "wrappingInfo")).wrappingColumn).toBe(80);
    }
  });
  test(`${kind} editor honors the current-line highlight preference`, async ({ page }, info) => {
    await open(page, info.outputPath("files"), kind);
    await configure(page, { renderLineHighlight: "none" });
    await page.evaluate(async fixture => (await import(fixture)).position(2, 3), fixture);
    await expect.poll(() => option(page, "renderLineHighlight")).toBe(baseline ? "line" : "none");
    await evidence(page, `${kind}-line-highlight`);
  });
}

test("the comparison disables automatic indentation when configured", async ({ page }, info) => {
  const root = info.outputPath("files");
  await open(page, root, "diff");
  await configure(page, { autoIndent: "none" });
  await page.evaluate(async fixture => (await import(fixture)).position(2, 14), fixture);
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await state(page, root)).content).toBe(baseline ? "Current content\n  second line\n  \n" : "Current content\n  second line\n\n");
  await evidence(page, "diff-auto-indent");
});

test("the comparison honors disabled quick suggestions", async ({ page }, info) => {
  await open(page, info.outputPath("files"), "diff");
  await configure(page, { quickSuggestions: { other: "off", comments: "off", strings: "off" } });
  await expect.poll(async () => (await option(page, "quickSuggestions")).other).toBe(baseline ? "on" : "off");
  await page.evaluate(async fixture => {
    const f = await import(fixture);
    f.suggest();
    f.position(1, 1);
  }, fixture);
  await page.keyboard.type("C");
  const suggestion = page.getByRole("option", { name: /CurrentCompletion/ });
  if (baseline) await expect(suggestion).toBeVisible();
  else {
    await page.waitForTimeout(800);
    await expect(suggestion).toBeHidden();
  }
  await evidence(page, "diff-quick-suggestions");
});
