import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("web-only extension commands are visible in the browser command palette", async ({ page }) => {
  test.setTimeout(90_000);
  const artifacts = join(process.cwd(), "temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "web-command-context-"));
  try {
    const extensions = join(root, "extensions");
    const extension = join(extensions, "context");
    const workspace = join(root, "workspace");
    mkdirSync(extension, { recursive: true });
    mkdirSync(workspace);
    writeFileSync(join(extension, "package.json"), JSON.stringify({
      publisher: "fixture",
      name: "context",
      version: "1.0.0",
      engines: { vscode: "*" },
      contributes: {
        commands: [
          { command: "ctx.browser", title: "Environment fixture browser" },
          { command: "ctx.desktop", title: "Environment fixture desktop" },
        ],
        menus: { commandPalette: [
          { command: "ctx.browser", when: "isWeb" },
          { command: "ctx.desktop", when: "!isWeb" },
        ] },
      },
    }));

    await page.goto("/");
    const palette = page.getByRole("button", { name: "Open command palette", exact: true });
    await expect(palette).toBeVisible({ timeout: 30_000 });
    await page.evaluate(async ({ workspace, extensions }) => {
      const fixture = await import("/tests/vscode-virtual-workbench.fixture.ts");
      await fixture.scanAndOpen(workspace, extensions, true);
    }, { workspace, extensions });
    await palette.click();
    await page.getByRole("combobox", { name: "Search commands" }).fill(">Environment fixture");
    await expect(page.getByRole("option", { name: "Environment fixture browser" })).toBeVisible();
    await expect(page.getByRole("option", { name: "Environment fixture desktop" })).toHaveCount(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
