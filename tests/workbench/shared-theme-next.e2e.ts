import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const colors = {
  "editor.background": "#f8f8ff", foreground: "#202020", "editor.foreground": "#202020",
  "dropdown.background": "#243a49", "dropdown.foreground": "#f4f2cc", "dropdown.border": "#de9900",
  "menu.selectionBackground": "#173765", "menu.selectionForeground": "#ffffff",
  "button.secondaryBackground": "#643057", "button.secondaryForeground": "#fff5d8",
  "button.secondaryHoverBackground": "#275450", "button.secondaryBorder": "#e79832",
};

async function evidence(page: Page, name: string) {
  if (!process.env.NEXT_THEME_EVIDENCE) return;
  await mkdir(process.env.NEXT_THEME_EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(process.env.NEXT_THEME_EVIDENCE, `${name}.png`), animations: "disabled" });
}

async function themed(page: Page, id: string) {
  await page.evaluate(async ({ colors, id }) => {
    const theme = await import("/tests/vscode-tree-theme.fixture.ts");
    await theme.installThemes([{
      id: "test.shared-next", contributes: { themes: [
        { id: "shared-next-light", label: "Shared Next Light", uiTheme: "vs", path: "theme.json" },
        { id: "shared-next-dark", label: "Shared Next Dark", uiTheme: "vs-dark", path: "theme.json" },
        { id: "shared-next-hc-light", label: "Shared Next HC Light", uiTheme: "hc-light", path: "theme.json" },
        { id: "shared-next-hc-dark", label: "Shared Next HC Dark", uiTheme: "hc-black", path: "theme.json" },
      ] },
      resources: { "theme.json": { contents: JSON.stringify({ colors }), encoding: "utf8", mimeType: "application/json" } }, errors: [],
    }]);
    theme.selectTheme(id);
  }, { colors, id });
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 640, height: 600 });
  await page.route("**/shared-theme-next", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/shared-theme-next");
  await page.evaluate(async () => (await import("/tests/shared-theme-next.fixture.ts")).mount());
  await expect(page.getByRole("combobox", { name: "Color theme" })).toBeVisible();
});

test("shared selectors preserve contributed dropdown colors in light dark and contrast themes", async ({ page }) => {
  const selector = page.getByRole("combobox", { name: "Color theme" });
  for (const kind of ["light", "dark", "hc-light", "hc-dark"]) {
    await themed(page, `shared-next-${kind}`);
    await evidence(page, `dropdown-${kind}`);
    await expect.soft(selector).toHaveCSS("background-color", "rgb(36, 58, 73)");
    await expect.soft(selector).toHaveCSS("color", "rgb(244, 242, 204)");
    await expect.soft(selector).toHaveCSS("border-color", "rgb(222, 153, 0)");
  }
});

test("shared selector keyboard highlight preserves the theme selection foreground", async ({ page }) => {
  await themed(page, "shared-next-light");
  const selector = page.getByRole("combobox", { name: "Color theme" });
  await selector.focus();
  await selector.press("ArrowDown");
  const option = page.getByRole("option", { name: "System", exact: true });
  await expect(option).toBeVisible();
  await evidence(page, "selector-highlight");
  await expect(option).toHaveCSS("background-color", "rgb(23, 55, 101)");
  await expect.soft(option).toHaveCSS("color", "rgb(255, 255, 255)");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(selector).toHaveText("Dark 2026");
});

test("shared secondary buttons preserve contributed colors and hover in every theme base", async ({ page }) => {
  const button = page.getByRole("button", { name: "Restore default layout" });
  for (const kind of ["light", "dark", "hc-light", "hc-dark"]) {
    await themed(page, `shared-next-${kind}`);
    await page.mouse.move(630, 590);
    await evidence(page, `secondary-${kind}`);
    await expect.soft(button).toHaveCSS("background-color", "rgb(100, 48, 87)");
    await expect.soft(button).toHaveCSS("color", "rgb(255, 245, 216)");
    await expect.soft(button).toHaveCSS("border-color", "rgb(231, 152, 50)");
    await button.hover();
    await expect.soft(button).toHaveCSS("background-color", "rgb(39, 84, 80)");
  }
});

test("built in light warning text stays readable on its light surface", async ({ page }) => {
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await page.setViewportSize({ width: 320, height: 600 });
  await evidence(page, "warning-light-narrow");
  const contrast = await page.getByRole("status").locator(".ui-notice-body").evaluate((element) => {
    const luminance = (color: string) => {
      const values = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map((n) => {
        const channel = n / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return values[0]! * 0.2126 + values[1]! * 0.7152 + values[2]! * 0.0722;
    };
    const foreground = luminance(getComputedStyle(element).color);
    const background = luminance(getComputedStyle(document.body).backgroundColor);
    return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
});

test("forced colors keeps pressed file picker actions distinct from idle actions", async ({ page }) => {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ forcedColors: "active", colorScheme, reducedMotion: "reduce" });
    const pressed = page.getByRole("button", { name: "Show hidden files" });
    await evidence(page, `forced-pressed-${colorScheme}`);
    await expect(pressed).toHaveAttribute("aria-pressed", "true");
    await expect.soft(pressed).toHaveCSS("border-style", "solid");
    await expect.soft(pressed).toHaveCSS("border-width", "1px");
    await pressed.focus();
    await pressed.press("Space");
    await expect(pressed).toHaveAttribute("aria-pressed", "false");
    await pressed.press("Space");
  }
});

test("forced colors preserves visible scrollbar thumbs while scrolling shared results", async ({ page }) => {
  const results = page.getByLabel("Scrollable results");
  expect(await results.evaluate((element) => element.offsetWidth - element.clientWidth)).toBeGreaterThan(2);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ forcedColors: "active", colorScheme });
    await results.hover();
    await page.mouse.wheel(0, 100);
    await expect.poll(() => results.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await evidence(page, `forced-scrollbar-${colorScheme}`);
    const paint = await results.evaluate((element) => ({
      thumb: getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor.match(/[\d.]+/g)!.slice(0, 3).map(Number),
      canvas: getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g)!.slice(0, 3).map(Number),
    }));
    expect.soft(paint.thumb).not.toEqual(paint.canvas);
  }
});
