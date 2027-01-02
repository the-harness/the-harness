import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { readExtensionManifest } from "../../packages/vscode-ext-host/src/manifest.ts";
import { readExtensionContributions } from "../../packages/vscode-ext-host/src/contributions.ts";
import { expect, test } from "./component-fixtures.ts";

const require = createRequire(new URL("../../packages/vscode-contributions/package.json", import.meta.url));
const { parse } = require("jsonc-parser");
const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ?? "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
function readColors(path: string): Record<string, string> {
  const data = parse(readFileSync(path, "utf8"));
  return { ...(data.include ? readColors(resolve(dirname(path), data.include)) : {}), ...data.colors };
}

test("Classic tree keyboard focus stays distinct from selection across contrast themes", async ({ page }) => {
  const directory = join(builtins, "theme-defaults");
  test.skip(!existsSync(join(directory, "package.json")), "Requires installed official themes");
  const manifest = (await readExtensionManifest(directory))!;
  const snapshots = await readExtensionContributions([manifest]);
  await page.goto("/tests/mount.html?entry=/tests/tree-focus.fixture.ts");
  await page.evaluate(async snapshots => (await import("/tests/vscode-tree-theme.fixture.ts")).installThemes(snapshots), snapshots);
  const tree = page.getByRole("tree");
  const row = tree.getByRole("treeitem", { name: /^Conversation 1,/ });
  await row.click();
  await tree.press("ArrowDown");
  const focused = tree.locator(".focused");
  for (const id of ["Dark+", "Default High Contrast", "Default High Contrast Light", "Light+"]) {
    await page.evaluate(async id => (await import("/tests/vscode-tree-theme.fixture.ts")).selectTheme(id), id);
    await expect(focused).toHaveAttribute("aria-selected", "false");
    await expect(focused).toHaveCSS("outline-style", "solid");
    await expect(row).toHaveCSS("outline-style", id.includes("Contrast") ? "dotted" : "none");
    if (!id.includes("Contrast")) await expect(focused).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  }
});

test("tree selection uses official active and inactive foregrounds without leaking across themes", async ({ page }) => {
  const directory = join(builtins, "theme-defaults");
  test.skip(!existsSync(join(directory, "package.json")), "Requires installed official themes");
  const manifest = (await readExtensionManifest(directory))!;
  const snapshots = await readExtensionContributions([manifest]);
  const declarations = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).contributes.themes;
  await page.goto("/tests/mount.html?entry=/tests/tree-focus.fixture.ts");
  await page.evaluate(async (snapshots) => (await import("/tests/vscode-tree-theme.fixture.ts")).installThemes(snapshots), snapshots);
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const row = tree.getByRole("treeitem", { name: /^Conversation 1,/ });
  for (const id of ["Dark 2026", "Light Modern"]) {
    const declaration = declarations.find((theme: { id: string }) => theme.id === id);
    const colors = readColors(join(directory, declaration.path));
    await page.evaluate(async (id) => (await import("/tests/vscode-tree-theme.fixture.ts")).selectTheme(id), id);
    const expected = await page.evaluate((colors) => {
      const probe = document.createElement("span");
      document.body.append(probe);
      const normalize = (value: string) => { probe.style.color = value; return getComputedStyle(probe).color; };
      const fallback = getComputedStyle(document.documentElement).getPropertyValue("--fg");
      const result = {
        active: normalize(colors["list.activeSelectionForeground"] ?? fallback),
        inactive: normalize(colors["list.inactiveSelectionForeground"] ?? fallback),
        background: normalize(colors["list.activeSelectionBackground"]),
        focus: normalize(colors.focusBorder),
      };
      probe.remove();
      return result;
    }, colors);
    await row.click();
    await expect(tree).toBeFocused();
    await expect(row).toHaveCSS("color", expected.active);
    await expect(row.getByText("Conversation 1", { exact: true })).toHaveCSS("color", expected.active);
    await expect(row).toHaveCSS("background-color", expected.background);
    await expect(row).toHaveCSS("outline-color", expected.focus);
    await page.getByRole("button", { name: "Before tree", exact: true }).focus();
    await expect(row).toHaveCSS("color", expected.inactive);
  }
});
