import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";
import { evaluateWhen } from "../../packages/vscode-ext-host/src/when-clause.ts";

// Keep extension inventories and live workspace hosts isolated from other specs.
test.use({ webServerFromWorkspaceRoot: true });

test("palette enablement follows the active file's native action kinds and provider lifecycle", async ({ page }) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(5_000);
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "command-kinds-"));
  const workspace = join(root, "workspace");
  const extensions = join(root, "extensions");
  const extension = join(extensions, "portable");
  mkdirSync(workspace);
  mkdirSync(extension, { recursive: true });
  writeFileSync(join(workspace, "eligible.txt"), "before action\n");
  writeFileSync(join(workspace, "other.txt"), "unrelated file\n");
  writeFileSync(join(extension, "package.json"), JSON.stringify({
    publisher: "test", name: "portable-actions", version: "1.0.0", main: "extension.cjs", activationEvents: ["*"],
    contributes: { commands: [
      { command: "portable.enable", title: "Portable enable actions" },
      { command: "portable.disable", title: "Portable disable actions" },
      { command: "portable.apply", title: "Portable apply action", enablement: "portable.enabled && supportedCodeAction =~ /(^|\\s)quickfix\\.portable\\b/" },
    ] },
  }));
  writeFileSync(join(extension, "extension.cjs"), `
const v = require("vscode");
exports.activate = ({ subscriptions }) => {
  for (const [id, handler] of [
    ["portable.enable", () => v.commands.executeCommand("setContext", "portable.enabled", true)],
    ["portable.disable", () => v.commands.executeCommand("setContext", "portable.enabled", false)],
    ["portable.apply", () => v.commands.executeCommand("portable.showActions")],
  ]) subscriptions.push(v.commands.registerCommand(id, handler));
};
`);
  const snapshot = () => page.evaluate(async () =>
    (await import("/tests/vscode-typescript-command-context.fixture.ts")).snapshot());
  const open = async (name: string) => {
    await expect(async () => page.evaluate(async path =>
      (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(path), join(workspace, name)),
    ).toPass();
    await expect.poll(snapshot).toMatchObject({ model: expect.stringContaining(`/${name}`) });
  };
  const search = async (title: string) => {
    await page.getByRole("button", { name: "Open command palette" }).click();
    await page.getByRole("combobox", { name: "Search commands" }).fill(`>${title}`);
    return page.getByRole("option", { name: title, exact: true });
  };
  const closePalette = async () => {
    const input = page.getByRole("combobox", { name: "Search commands" });
    await expect(async () => {
      if (await input.isVisible()) await input.press("Escape");
      await expect(input).toBeHidden({ timeout: 300 });
    }).toPass();
  };
  try {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await page.evaluate(async ({ workspace, extensions }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace, extensions, true),
    { workspace, extensions });
    await expect.poll(() => page.evaluate(async root =>
      (await import("/tests/vscode-typescript-command-context.fixture.ts")).hostReady(root), workspace),
    { timeout: 20_000 }).toBe(true);
    await open("eligible.txt");
    await page.evaluate(async () => (await import("/tests/vscode-typescript-command-context.fixture.ts")).install());
    await expect.poll(snapshot).toMatchObject({ kinds: expect.stringContaining("quickfix.portable") });
    await expect(await search("Portable apply action")).toHaveCount(0);
    await closePalette();
    await (await search("Portable enable actions")).click();
    await expect.poll(snapshot).toMatchObject({ enabled: true });
    await (await search("Portable apply action")).click();
    await expect(page.getByRole("option", { name: "Portable native action", exact: true })).toBeAttached();
    await page.getByRole("listbox", { name: "Action Widget" }).press("Enter");
    await expect.poll(snapshot).toMatchObject({ text: "action applied\n", requests: expect.any(Number), applied: 1 });
    expect((await snapshot()).requests).toBeGreaterThan(0);
    await page.getByRole("textbox", { name: "Editor content" }).press("ControlOrMeta+s");
    await expect.poll(() => readFileSync(join(workspace, "eligible.txt"), "utf8")).toBe("action applied\n");
    await open("other.txt");
    await expect.poll(snapshot).toMatchObject({ kinds: expect.not.stringContaining("quickfix.portable"), text: "unrelated file\n" });
    await expect(await search("Portable apply action")).toHaveCount(0);
    await closePalette();
    await open("eligible.txt");
    await expect(await search("Portable apply action")).toBeVisible();
    await closePalette();
    await page.evaluate(async () => (await import("/tests/vscode-typescript-command-context.fixture.ts")).removeProvider());
    await expect.poll(snapshot).toMatchObject({ kinds: expect.not.stringContaining("quickfix.portable") });
    await expect(await search("Portable apply action")).toHaveCount(0);
    await closePalette();
    await page.evaluate(async () => (await import("/tests/vscode-typescript-command-context.fixture.ts")).registerProvider());
    await expect(await search("Portable apply action")).toBeVisible();
    await closePalette();
    await (await search("Portable disable actions")).click();
    await expect.poll(snapshot).toMatchObject({ enabled: false });
    await expect(await search("Portable apply action")).toHaveCount(0);
    await closePalette();
  } finally {
    await page.evaluate(async () => (await import("/tests/vscode-typescript-command-context.fixture.ts")).dispose());
    rmSync(root, { recursive: true, force: true });
  }
});

test("when clauses retain comparisons, quoted slashes and regex literals", () => {
  const values: Record<string, unknown> = { "config.js/ts.enabled": true, name: "a/b" };
  const context = (key: string) => values[key];
  for (const expression of [
    "config.js/ts.enabled", "name == 'a/b'", "name === 'a/b'", "name != 'other'",
    "name !== 'other'", "name =~ /^a\\/b$/", "config.js/ts.enabled && name =~ /b$/",
  ]) expect(evaluateWhen(expression, context), expression).toBe(true);
  expect(evaluateWhen("!config.js/ts.enabled || name == 'other'", context)).toBe(false);
});
