import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const colors = {
  "editor.background": "#fffaf0", foreground: "#2b2430", "editor.foreground": "#2b2430",
  "input.background": "#243a49", "input.foreground": "#fff3bf", "descriptionForeground": "#713b63",
  "button.background": "#f3dfaa", "button.foreground": "#3e2a43", "button.hoverBackground": "#f3dfaa",
  "inputValidation.warningBackground": "#362a40", "inputValidation.warningForeground": "#fff1c1", "inputValidation.warningBorder": "#a36cba",
  "inputValidation.infoBackground": "#193f40", "inputValidation.infoForeground": "#ddfff5", "inputValidation.infoBorder": "#598885",
  errorForeground: "#8d1754", "scrollbarSlider.background": "#548f83", "scrollbarSlider.activeBackground": "#9c3a77",
  "selection.background": "#e3b4d4",
};

async function evidence(page: Page, name: string) {
  if (!process.env.FOUNDATION_EVIDENCE) return;
  await mkdir(process.env.FOUNDATION_EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(process.env.FOUNDATION_EVIDENCE, `${name}.png`), animations: "disabled" });
}

async function pixel(page: Page, x: number, y: number) {
  const png = await page.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 } });
  return page.evaluate(async data => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    return [...context.getImageData(0, 0, 1, 1).data];
  }, png.toString("base64"));
}

async function theme(page: Page, kind = "light") {
  await page.evaluate(async ({ colors, kind }) => {
    const theme = await import("/tests/vscode-tree-theme.fixture.ts");
    await theme.installThemes([{
      id: "test.foundation", contributes: { themes: [
        { id: "foundation-light", label: "Foundation Light", uiTheme: "vs", path: "theme.json" },
        { id: "foundation-dark", label: "Foundation Dark", uiTheme: "vs-dark", path: "theme.json" },
      ] }, resources: { "theme.json": { contents: JSON.stringify({ colors }), encoding: "utf8", mimeType: "application/json" } }, errors: [],
    }]);
    theme.selectTheme(`foundation-${kind}`);
  }, { colors, kind });
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 640, height: 680 });
  await page.route("**/theme-foundation", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/theme-foundation");
  await page.evaluate(async () => (await import("/tests/theme-foundation.fixture.ts")).mount());
});

test("native text fields honor the theme input foreground on contrasting input surfaces", async ({ page }) => {
  await theme(page);
  await evidence(page, "input-foreground");
  await expect(page.getByRole("textbox", { name: "Prompt" })).toHaveCSS("color", "rgb(255, 243, 191)");
});

test("supporting text honors the theme description foreground", async ({ page }) => {
  await theme(page);
  await evidence(page, "description-foreground");
  await expect(page.locator(".theme-description")).toHaveCSS("color", "rgb(113, 59, 99)");
});

test("primary button shortcuts retain the contributed button foreground", async ({ page }) => {
  await theme(page);
  await evidence(page, "button-shortcut");
  await expect(page.getByRole("button", { name: "Continue Enter" }).locator("kbd")).toHaveCSS("color", "rgb(62, 42, 67)");
});

test("warning banners honor validation foreground and border alongside the background", async ({ page }) => {
  await theme(page);
  const warning = page.getByRole("status").filter({ hasText: "Some changes" });
  await evidence(page, "warning-banner");
  await expect.soft(warning).toHaveCSS("color", "rgb(255, 241, 193)");
  await expect.soft(warning).toHaveCSS("border-color", "rgb(163, 108, 186)");
});

test("information banners honor their validation theme colors", async ({ page }) => {
  await theme(page);
  const notice = page.getByRole("status").filter({ hasText: "The workspace" });
  await evidence(page, "info-banner");
  await expect.soft(notice).toHaveCSS("background-color", "rgb(25, 63, 64)");
  await expect.soft(notice).toHaveCSS("color", "rgb(221, 255, 245)");
  await expect.soft(notice).toHaveCSS("border-color", "rgb(89, 136, 133)");
});

test("inline errors honor the theme error foreground", async ({ page }) => {
  await theme(page);
  const error = page.getByRole("alert");
  await evidence(page, "error-foreground");
  await expect(error.locator(".ui-notice-body")).toHaveCSS("color", "rgb(141, 23, 84)");
  await expect(error.locator(".ui-notice-icon")).toHaveCSS("color", "rgb(141, 23, 84)");
});

test("checked switches retain an outside keyboard focus ring", async ({ page }) => {
  await page.getByRole("textbox", { name: "Prompt" }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const toggle = page.getByRole("switch", { name: "Wrap code blocks" });
  await expect(toggle).toBeFocused();
  await evidence(page, "checkbox-focus");
  await expect(toggle).toHaveCSS("outline-style", "solid");
  await expect(toggle).toHaveCSS("outline-offset", "2px");
});

test("native text selection honors the contributed workbench selection background", async ({ page }) => {
  await theme(page);
  const input = page.getByRole("textbox", { name: "Prompt" });
  await input.focus();
  await input.selectText();
  await evidence(page, "text-selection");
  expect(await input.evaluate(element => getComputedStyle(element, "::selection").backgroundColor)).toBe("rgb(227, 180, 212)");
});

test("scrollbar corners use the surrounding surface in dark themes", async ({ page }) => {
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  const scroll = page.getByLabel("Scrollable results");
  const bounds = (await scroll.boundingBox())!;
  await evidence(page, "scrollbar-corner");
  expect(await pixel(page, bounds.x + bounds.width - 5, bounds.y + bounds.height - 5)).toEqual([18, 19, 20, 255]);
});

test("dragged scrollbar thumbs honor the contributed active color", async ({ page }) => {
  await theme(page);
  const scroll = page.getByLabel("Scrollable results");
  const bounds = (await scroll.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width - 5, bounds.y + 8);
  await page.mouse.down();
  await evidence(page, "scrollbar-active");
  const background = await pixel(page, bounds.x + bounds.width - 5, bounds.y + 8);
  await page.mouse.up();
  expect(background).toEqual([156, 58, 119, 255]);
});
