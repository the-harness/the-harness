import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type Locator } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

async function clickMenu(page: Page, item: Locator) {
  await item.hover();
  // Monaco ignores pointer-up during the context menu's initial 100ms.
  await page.waitForTimeout(150);
  await item.click();
}

async function open(page: Page, path: string) {
  await expect(async () => page.evaluate(async path => {
    await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path);
  }, path)).toPass({ timeout: 30_000 });
}

async function execute(page: Page, command: string, args: unknown[] = []) {
  return await page.evaluate(async ({ command, args }) => {
    const fixture = await import("/tests/vscode-virtual-workbench.fixture.ts");
    return await fixture.execute(fixture.activeHost()!, command, args);
  }, { command, args });
}

function paths(name: string) {
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, name));
  const project = join(root, "project"), extensions = join(root, "extensions");
  mkdirSync(project); mkdirSync(extensions);
  return { root, project, extensions };
}

async function prepare(page: Page, project: string, extensions: string) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "Open command palette", exact: true })).toBeVisible();
  await page.evaluate(async ({ project, extensions }) => {
    (await import("/tests/vscode-editor-context.fixture.ts")).configureNpm();
    await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(project, extensions, true);
    await (await import("/tests/vscode-builtin-languages.fixture.ts")).refreshContributions();
  }, { project, extensions });
  await expect.poll(() => page.evaluate(async () =>
    (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(),
  )).toBeTruthy();
}

test("official npm Run Script follows the current editor resource and executes from its context menu", async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(!existsSync(join(builtins, "npm/package.json")), "Official npm bundle is not installed");
  const { root, project, extensions } = paths("npm-editor-context-");
  try {
  symlinkSync(join(builtins, "npm"), join(extensions, "npm"));
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "editor-context-fixture", scripts: {
    marker: "node -e \"require('fs').writeFileSync('RAN_SELECTED','ok')\"",
  } }, null, 2));
  writeFileSync(join(project, "notes.txt"), "plain-marker\n");
  writeFileSync(join(project, ".npmrc"), ["offline=true", "audit=false", "fund=false", "update-notifier=false", "ignore-scripts=true", "global=false", `cache=${join(root, "npm-cache")}`].join("\n"));
  await prepare(page, project, extensions);
  await open(page, join(project, "package.json"));
  const script = () => page.locator(".view-line span").filter({ hasText: /^"marker"$/ }).first();
  await script().click({ button: "right" });
  const run = page.getByRole("menuitem", { name: "Run Script", exact: true });
  await expect(run).toBeVisible();
  await clickMenu(page, run);
  await expect.poll(() => existsSync(join(project, "RAN_SELECTED")), { timeout: 15_000 }).toBe(true);
  await open(page, join(project, "notes.txt"));
  await page.locator(".view-line").filter({ hasText: "plain-marker" }).click({ button: "right" });
  await expect(run).toHaveCount(0);
  await page.keyboard.press("Escape");
  await open(page, join(project, "package.json"));
  await script().click({ button: "right" });
  await expect(run).toBeVisible();
  await page.screenshot({ path: join(root, "package-context.png") });
  await page.keyboard.press("Escape");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("editor context actions keep resource, language, selection and extension keys local to real and virtual editors", async ({ page }) => {
  test.setTimeout(90_000);
  const { root, project, extensions } = paths("scoped-editor-context-");
  try {
  writeFileSync(join(project, "package.json"), '{"name":"scoped-editor"}\n');
  writeFileSync(join(project, "notes.txt"), "plain-marker\n");
  const directory = join(extensions, "context-probe"); mkdirSync(directory);
  const conditions = [
    ["package", "Package Action", "resourceScheme == file && resourceFilename == package.json && editorLangId == json"],
    ["text", "Text Action", "resourceScheme == file && resourceExtname == '.txt' && editorLangId == plaintext"],
    ["selection", "Selection Action", "editorHasSelection && editorTextFocus && editorLangId == plaintext"],
    ["gate", "Context Gate", "fixture.menuEnabled && resourceScheme == file"],
    ["virtual", "Virtual Action", "resourceScheme == fixture-menu && resourceFilename == package.json && editorLangId == json"],
  ];
  writeFileSync(join(directory, "package.json"), JSON.stringify({ publisher: "fixture", name: "editor-context", version: "1.0.0", main: "entry.cjs", activationEvents: ["onStartupFinished"], contributes: {
    commands: conditions.map(([id, title]) => ({ command: `fixture.context.${id}`, title })),
    menus: { "editor/context": conditions.map(([id, , when]) => ({ command: `fixture.context.${id}`, when, group: "navigation" })) },
  } }));
  writeFileSync(join(directory, "entry.cjs"), `
const v=require("vscode"),fs=require("node:fs");
exports.activate=context=>{
 const record=resource=>{const editor=v.window.activeTextEditor;fs.writeFileSync(${JSON.stringify(join(root, "clicked.json"))},JSON.stringify({isUri:resource instanceof v.Uri,scheme:resource.scheme,path:resource.path,active:editor?.document.uri.toString(),selection:editor?.document.getText(editor.selection)}));};
 for(const id of ["package","text","selection","gate","virtual"])context.subscriptions.push(v.commands.registerCommand("fixture.context."+id,record));
 context.subscriptions.push(v.commands.registerCommand("fixture.context.language",value=>v.languages.setTextDocumentLanguage(v.window.activeTextEditor.document,value)));
 context.subscriptions.push(v.commands.registerCommand("fixture.context.toggle",value=>v.commands.executeCommand("setContext","fixture.menuEnabled",value)));
 context.subscriptions.push(v.workspace.registerTextDocumentContentProvider("fixture-menu",{provideTextDocumentContent:()=>'{"virtual":true}'}));
 context.subscriptions.push(v.commands.registerCommand("fixture.context.openVirtual",async()=>{const doc=await v.workspace.openTextDocument(v.Uri.parse("fixture-menu:/package.json"));await v.languages.setTextDocumentLanguage(doc,"json");await v.window.showTextDocument(doc,{});}));
};
`);
  await prepare(page, project, extensions);
  await open(page, join(project, "package.json"));
  await execute(page, "fixture.context.toggle", [true]);
  const packageText = () => page.locator(".view-line").filter({ hasText: '"scoped-editor"' }).first();
  await packageText().click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Package Action", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Text Action", exact: true })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Context Gate", exact: true })).toBeVisible();
  await clickMenu(page, page.getByRole("menuitem", { name: "Package Action", exact: true }));
  await expect.poll(() => existsSync(join(root, "clicked.json"))).toBe(true);
  expect(JSON.parse(readFileSync(join(root, "clicked.json"), "utf8"))).toMatchObject({ isUri: true, scheme: "file", path: join(project, "package.json") });
  await execute(page, "fixture.context.toggle", [false]);
  await packageText().click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Context Gate", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "package.json", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Split Right", exact: true }).click();
  await open(page, join(project, "notes.txt"));
  const text = page.locator(".view-line").filter({ hasText: "plain-marker" }).first();
  await text.click();
  await page.keyboard.press("Home"); await page.keyboard.press("Shift+End");
  await text.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Selection Action", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Text Action", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Package Action", exact: true })).toHaveCount(0);
  await clickMenu(page, page.getByRole("menuitem", { name: "Selection Action", exact: true }));
  await expect.poll(() => JSON.parse(readFileSync(join(root, "clicked.json"), "utf8"))).toMatchObject({ path: join(project, "notes.txt"), active: `file://${join(project, "notes.txt")}`, selection: "plain-marker" });
  await execute(page, "fixture.context.language", ["json"]);
  await text.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Text Action", exact: true })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Selection Action", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await execute(page, "fixture.context.language", ["plaintext"]);
  await text.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Text Action", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await packageText().click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Package Action", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Selection Action", exact: true })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Text Action", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await execute(page, "fixture.context.openVirtual");
  await page.locator(".view-line").filter({ hasText: '"virtual"' }).first().click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Virtual Action", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Package Action", exact: true })).toHaveCount(0);
  await clickMenu(page, page.getByRole("menuitem", { name: "Virtual Action", exact: true }));
  await expect.poll(() => JSON.parse(readFileSync(join(root, "clicked.json"), "utf8"))).toMatchObject({ isUri: true, scheme: "fixture-menu", path: "/package.json", active: "fixture-menu:/package.json" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
