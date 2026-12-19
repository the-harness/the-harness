import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("an open file updates its icon after choosing another contributed icon theme", async ({ page }) => {
  test.setTimeout(60_000);
  const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
    process.env.HARNESS_VSCODE_BUILTINS_DIR ??
    "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
  test.skip(!existsSync(join(builtins, "theme-modern-icons/package.json")), "Requires official VS Code icon themes");
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "icon-refresh-"));
  const extensions = join(root, "extensions");
  mkdirSync(extensions);
  for (const name of readdirSync(builtins).filter((name) => name.startsWith("theme-"))) {
    cpSync(join(builtins, name), join(extensions, name), { recursive: true });
  }
  writeFileSync(join(root, "appearance.ts"), "const appearance = true;\n");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async (directory) =>
    (await import("/tests/vscode-appearance.fixture.ts")).loadThemes(directory), extensions);
  await page.evaluate(async (root) =>
    (await import("/tests/vscode-appearance.fixture.ts")).openDocument(root), root);
  const tab = page.locator('.workbench-tab[title="appearance.ts"]');
  const icon = tab.locator(".workbench-tab-icon");
  await expect(tab).toBeVisible();
  await page.keyboard.press("ControlOrMeta+,");
  const icons = page.getByRole("combobox", { name: "File icon theme", exact: true });
  await icons.click();
  await page.getByRole("option", { name: "VS Code Modern Icons", exact: true }).click();
  await page.getByRole("button", { name: "Close Settings", exact: true }).click();
  await expect(page.locator(".settings-backdrop")).toBeHidden();
  await expect(page.locator('[data-vscode-icon-theme="vscode-modern-icons"]')).toHaveCount(1);
  await tab.click();
  if (process.env.HARNESS_UX_CAPTURE_DIR) {
    await page.addStyleTag({ content: ".workbench-tab-icon { display: inline-block; width: 1em; height: 1em; }" });
    mkdirSync(process.env.HARNESS_UX_CAPTURE_DIR, { recursive: true });
    const bounds = (await tab.boundingBox())!;
    await page.screenshot({
      path: join(process.env.HARNESS_UX_CAPTURE_DIR, `${process.env.HARNESS_UX_PHASE ?? "after"}-icon-refresh.png`),
      animations: "disabled",
      clip: { x: bounds.x - 2, y: bounds.y - 2, width: 420, height: 140 },
    });
  }
  await expect(icon).toHaveClass(/-icon-_typescript(?:\s|$)/);
  await expect(icon).toHaveCSS("mask-image", /url\(/);
  expect(errors).toEqual([]);
});
