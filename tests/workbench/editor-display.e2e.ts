import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

for (const scenario of ["theme", "inline", "wrapping", "indicators"]) {
  test(`editor display respects live ${scenario} changes`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1920, height: 900 });
    const root = testInfo.outputPath("files");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "before.txt"), `const previous = "${"before ".repeat(50)}";\n`);
    await writeFile(join(root, "after.txt"), `const current = "${"after ".repeat(50)}";\n`);
    await page.goto("/");
    await waitForWorkbench(page);
    await page.evaluate(async ({ root, diff }) => {
      await (await import("/tests/editor-display.fixture.ts")).open(root, diff);
    }, { root, diff: scenario !== "theme" });
    await expect(page.locator(".monaco-editor:visible").first()).toBeVisible();
    if (scenario === "indicators") await expect(page.locator(".insert-sign, .delete-sign").filter({ visible: true })).toHaveCount(2);
    const before = process.env.EDITOR_BASELINE === "1";
    const evidence = process.env.EDITOR_EVIDENCE;
    if (evidence) await page.screenshot({ path: join(evidence, `${scenario}-before.png`) });
    await page.evaluate(async (scenario) => {
      const fixture = await import("/tests/editor-display.fixture.ts");
      if (scenario === "theme") fixture.theme();
      if (scenario === "inline") fixture.options({ renderSideBySide: false });
      if (scenario === "wrapping") fixture.options({ diffWordWrap: "on" });
      if (scenario === "indicators") fixture.options({ renderIndicators: false });
    }, scenario);
    await page.waitForTimeout(300);
    if (evidence) await page.screenshot({ path: join(evidence, `${scenario}-${before ? "broken" : "after"}.png`) });
    if (scenario === "theme") {
      await expect(page.locator(".monaco-editor:visible").first()).toHaveCSS("background-color", "rgb(18, 59, 36)");
    } else {
      const state = await page.evaluate(async () => {
        return (await import("/tests/editor-display.fixture.ts")).state();
      });
      expect(state.originalReadOnly).toBe(true);
      if (scenario === "inline") expect(state.inline).toBeLessThan(50);
      if (scenario === "wrapping") expect(state.wrapping).toBe(true);
      if (scenario === "indicators") await expect(page.locator(".insert-sign, .delete-sign").filter({ visible: true })).toHaveCount(0);
    }
  });
}
