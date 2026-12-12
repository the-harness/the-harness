import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

async function evidence(page: Page, name: string) {
  if (!process.env.COMMON_EVIDENCE) return;
  await mkdir(process.env.COMMON_EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(process.env.COMMON_EVIDENCE, `${name}.png`), animations: "disabled" });
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 600 });
  await page.route("**/shared-control-audit", (route) => route.fulfill({
    contentType: "text/html", body: '<!doctype html><div id="app"></div>',
  }));
  await page.goto("/shared-control-audit");
  await page.evaluate(async () => (await import("/tests/shared-control-audit.fixture.ts")).mount());
  await expect(page.getByRole("button", { name: "Add Provider", exact: true })).toBeVisible();
});

test("forced colors preserves mask icons in shared actions and selectors", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  const icon = page.getByRole("button", { name: "Edit", exact: true }).locator("span");
  await evidence(page, "forced-icons");
  const colors = await icon.evaluate((element) => {
    const style = getComputedStyle(element);
    return { paint: style.backgroundColor, text: style.color };
  });
  expect(colors.paint).toBe(colors.text);
  await page.getByRole("combobox", { name: "Theme", exact: true }).click();
  const check = page.getByRole("option", { name: "Theme option 45", exact: true }).locator(".i-codicon-check");
  const checkColors = await check.evaluate((element) => {
    const style = getComputedStyle(element);
    return { paint: style.backgroundColor, text: style.color };
  });
  expect(checkColors.paint).toBe(checkColors.text);
  await page.keyboard.press("Escape");
  const action = page.getByRole("button", { name: "Edit", exact: true });
  await action.evaluate((button) => { button.style.color = "white"; });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ forcedColors: "active", colorScheme });
    const inherited = await action.evaluate((button) => ({
      parent: getComputedStyle(button).color,
      icon: getComputedStyle(button.firstElementChild!).backgroundColor,
    }));
    expect(inherited.icon).toBe(inherited.parent);
  }
});

test("primary buttons keep a visible keyboard focus ring in the light theme", async ({ page }) => {
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  const button = page.getByRole("button", { name: "Add Provider", exact: true });
  await page.keyboard.press("Tab");
  await expect(button).toBeFocused();
  await evidence(page, "primary-focus");
  await expect(button).toHaveCSS("outline-offset", "2px");
});

test("long Switch labels keep the native toggle at its full width", async ({ page }) => {
  const toggle = page.getByRole("switch", { name: "Wrap long code blocks in the conversation transcript", exact: true });
  await evidence(page, "switch-label");
  expect((await toggle.boundingBox())!.width).toBe(14);
  await toggle.click();
  await expect(toggle).toBeChecked();
});

test("Switch forwards native descriptions, ids and form attributes to the input", async ({ page }) => {
  const toggle = page.getByRole("switch", { name: "Wrap long code blocks in the conversation transcript", exact: true });
  await expect(toggle).toHaveAccessibleDescription("Keep code visible within the editor.");
  await expect(toggle).toHaveAttribute("id", "wrap-code");
  await expect(toggle).toHaveAttribute("name", "wrapCode");
});
