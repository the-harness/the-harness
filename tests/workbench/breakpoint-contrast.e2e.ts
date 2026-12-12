import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

for (const colorScheme of ["dark", "light"] as const) {
  test(`forced colors keep enabled breakpoints visible in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active", colorScheme });
    await page.setViewportSize({ width: 820, height: 340 });
    await page.goto("/tests/breakpoint-states.fixture.html");
    await page.evaluate(async () => (await import("/tests/breakpoint-states.fixture.ts")).show("normal"));
    const glyph = page.locator(".harness-breakpoint:not(.disabled)");
    await expect(glyph).toBeVisible();
    const directory = process.env.BREAKPOINT_CONTRAST_EVIDENCE;
    if (directory) {
      mkdirSync(directory, { recursive: true });
      await page.screenshot({ path: join(directory, `${colorScheme}.png`), animations: "disabled" });
    }
    const colors = await glyph.evaluate((node) => {
      const probe = document.createElement("span");
      probe.style.color = "CanvasText";
      document.body.appendChild(probe);
      const foreground = getComputedStyle(probe).color;
      probe.remove();
      return { foreground, glyph: getComputedStyle(node, "::after").backgroundColor };
    });
    expect(colors.glyph).toBe(colors.foreground);
  });
}
