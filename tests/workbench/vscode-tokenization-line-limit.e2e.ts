import { expect, test, type Page } from "./fixtures.ts";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";

const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
  process.env.HARNESS_VSCODE_BUILTINS_DIR ??
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
const artifacts = "temp/artifacts";

async function openTokenizationFixture(page: Page, name: string, source: string) {
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(process.cwd(), artifacts, "tokenization-lines-"));
  const text = [2499, 2500, 3000].map((length) => source.padEnd(length, " ")).join("\n");
  writeFileSync(join(root, name), text);
  await page.goto("/");
  await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
  await page.evaluate(async (root) =>
    (await import("/tests/vscode-builtin-languages.fixture.ts")).openWorkspaceFolder(root),
    root,
  );
  const prepared = await page.evaluate(async ({ builtins, root }) =>
    (await import("/tests/vscode-builtin-languages.fixture.ts")).prepareContributions(builtins, root),
    { builtins, root },
  );
  await page.evaluate(async (path) =>
    (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path),
    join(root, name),
  );
  await expect(page.locator(".file-editor-view .monaco-editor.focused")).toBeVisible();
  return { prepared, root };
}

const state = (page: Page) => page.evaluate(async () =>
  (await import("/tests/vscode-builtin-languages.fixture.ts")).tokenizationLineState(),
);
const setTypeScriptLimit = (page: Page, value?: number) => page.evaluate(async (value) =>
  (await import("/tests/vscode-builtin-languages.fixture.ts")).setTypeScriptTokenizationLineLimit(value),
  value,
);

for (const fixture of [
  { extension: "csharp", language: "csharp", name: "limit.cs", source: 'string marker = "value";' },
  { extension: "javascript", language: "javascript", name: "limit.js", source: 'const marker = "value";' },
]) {
  test(`official ${fixture.language} 2500-character default limits real FileEditorView tokenization`, async ({ page }) => {
    test.setTimeout(90_000);
    test.skip(!existsSync(join(builtins, fixture.extension, "package.json")), "Requires installed VS Code builtins");
    const errors = await captureBrowserErrors(page);
    const manifest = JSON.parse(readFileSync(join(builtins, fixture.extension, "package.json"), "utf8"));
    const declaredLimit = manifest.contributes.configurationDefaults[`[${fixture.language}]`]["editor.maxTokenizationLineLength"];
    expect(declaredLimit).toBe(2500);
    const { prepared, root } = await openTokenizationFixture(page, fixture.name, fixture.source);
    try {
    const extensionId = `${manifest.publisher}.${manifest.name}`;
    expect(prepared.issues.filter((issue) => issue.extensionId === extensionId)).toEqual([]);
    expect(prepared.grammars[fixture.language]?.extensionId).toBe(extensionId);
    await expect.poll(async () => (await state(page)).lines.map((line) => line.tokenCount > 1)).toEqual([true, false, false]);
    const observed = await state(page);
    const browserErrors = await errors();
    writeFileSync(join(root, `tokenization-line-limit-${fixture.language}.json`), JSON.stringify({
      extension: manifest.publisher + "." + manifest.name,
      declaredLimit,
      ...observed,
      browserErrors,
    }, null, 2));
    expect(observed.language).toBe(fixture.language);
    expect(observed.configuredLimit).toBe(declaredLimit);
    expect(observed.lines.map((line) => line.length)).toEqual([2499, 2500, 3000]);
    expect(browserErrors).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("TypeScript user line-limit overrides update real FileEditorView tokens without reloading contributions", async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(!existsSync(join(builtins, "typescript-basics/package.json")), "Requires installed VS Code builtins");
  const errors = await captureBrowserErrors(page);
  const { prepared, root } = await openTokenizationFixture(page, "limit.ts", 'const marker: string = "value";');
  try {
  const manifest = JSON.parse(readFileSync(join(builtins, "typescript-basics/package.json"), "utf8"));
  const extensionId = `${manifest.publisher}.${manifest.name}`;
  expect(prepared.issues.filter((issue) => issue.extensionId === extensionId)).toEqual([]);
  expect(prepared.grammars.typescript?.extensionId).toBe(extensionId);
  await expect.poll(async () => (await state(page)).lines.every((line) => line.tokenCount > 1)).toBe(true);
  const initial = await state(page);
  await setTypeScriptLimit(page, 2500);
  await expect.poll(async () => (await state(page)).lines.map((line) => line.tokenCount > 1)).toEqual([true, false, false]);
  const limited = await state(page);
  await setTypeScriptLimit(page, 3500);
  await expect.poll(async () => (await state(page)).lines.every((line) => line.tokenCount > 1)).toBe(true);
  const expanded = await state(page);
  await setTypeScriptLimit(page);
  await expect.poll(async () => (await state(page)).configuredLimit).toBe(20_000);
  const restored = await state(page);
  const browserErrors = await errors();
  writeFileSync(join(root, "tokenization-line-limit-typescript.json"), JSON.stringify({ initial, limited, expanded, restored, browserErrors }, null, 2));
  expect(initial.language).toBe("typescript");
  expect(initial.configuredLimit).toBe(20_000);
  expect(limited.configuredLimit).toBe(2500);
  expect(expanded.configuredLimit).toBe(3500);
  expect(restored.lines.every((line) => line.tokenCount > 1)).toBe(true);
  expect(browserErrors).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
