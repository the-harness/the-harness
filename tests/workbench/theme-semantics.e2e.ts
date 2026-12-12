import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test, expect, type Page } from "./fixtures.ts";

const colors = {
  "editor.background": "#ffffff", foreground: "#202020", "editor.foreground": "#202020",
  "input.border": "#56835b", "input.placeholderForeground": "#315b6b",
  "list.hoverBackground": "#d3e7ed", "quickInputList.focusBackground": "#294e31",
  "quickInputList.focusForeground": "#dff3ce", "menu.selectionBackground": "#294e31",
  "menu.selectionForeground": "#dff3ce", "textCodeBlock.background": "#e2ebd3",
  "inputValidation.errorBackground": "#f6dfc4", "inputValidation.errorBorder": "#7f482a",
  "inputValidation.errorForeground": "#633512", "widget.shadow": "#00000000",
};
async function evidence(page: Page, name: string) {
  if (!process.env.THEME_EVIDENCE) return;
  await mkdir(process.env.THEME_EVIDENCE, { recursive: true });
  const target = name === "forced-menu" ? page.getByRole("menu", { name: "Theme actions", exact: true }) : page;
  await target.screenshot({ path: join(process.env.THEME_EVIDENCE, `${name}.png`), animations: "disabled" });
}

test.beforeEach(async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.route("**/theme-semantics", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  if (info.title.startsWith("forced colors")) await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/theme-semantics");
  await page.evaluate(async (colors) => {
    (await import("/tests/theme-semantics.fixture.ts")).mount();
    const theme = await import("/tests/vscode-tree-theme.fixture.ts");
    await theme.installThemes([{
      id: "test.semantic-themes", contributes: { themes: [
        { id: "semantic-light", label: "Semantic Light", uiTheme: "vs", path: "theme.json" },
        { id: "semantic-dark", label: "Semantic Dark", uiTheme: "vs-dark", path: "theme.json" },
      ] },
      resources: { "theme.json": { contents: JSON.stringify({ colors }), encoding: "utf8", mimeType: "application/json" } }, errors: [],
    }]);
    theme.selectTheme("semantic-light");
  }, colors);
});

test("theme input borders and placeholder colors reach native fields", async ({ page }) => {
  const input = page.getByRole("textbox", { name: "Search settings" });
  await evidence(page, "input");
  await expect(input).toHaveCSS("border-color", "rgb(86, 131, 91)");
  expect(await input.evaluate((input) => getComputedStyle(input, "::placeholder").color)).toBe("rgb(49, 91, 107)");
});

test("theme hover color reaches icon actions", async ({ page }) => {
  const candidate = page.getByRole("button", { name: "Dismiss", exact: true });
  await candidate.hover();
  await evidence(page, "hover");
  await expect(candidate).toHaveCSS("background-color", "rgb(211, 231, 237)");
});

test("theme quick pick focus colors reach the active candidate in either base", async ({ page }) => {
  await page.getByRole("button", { name: "Choose appearance", exact: true }).click();
  for (const id of ["semantic-light", "semantic-dark"]) {
    await page.evaluate(async (id) => (await import("/tests/vscode-tree-theme.fixture.ts")).selectTheme(id), id);
    const active = page.locator(".quick-input-item.active");
    await evidence(page, `pick-${id}`);
    await expect(active).toHaveCSS("background-color", "rgb(41, 78, 49)");
    await expect(active).toHaveCSS("color", "rgb(223, 243, 206)");
  }
});

test("theme menu selection foreground and background reach highlighted actions", async ({ page }) => {
  const trigger = page.getByRole("button", { name: "Theme actions", exact: true });
  await trigger.focus();
  await trigger.press("ArrowDown");
  const item = page.getByRole("menuitem", { name: "Save changes", exact: true });
  await evidence(page, "menu");
  await expect(item).toHaveCSS("background-color", "rgb(41, 78, 49)");
  await expect(item).toHaveCSS("color", "rgb(223, 243, 206)");
});

test("theme validation error colors reach error banners", async ({ page }) => {
  const alert = page.getByRole("alert");
  await evidence(page, "validation");
  await expect(alert).toHaveCSS("background-color", "rgb(246, 223, 196)");
  await expect(alert).toHaveCSS("border-color", "rgb(127, 72, 42)");
  await expect(alert).toHaveCSS("color", "rgb(99, 53, 18)");
});

test("theme code block background reaches Markdown code", async ({ page }) => {
  await evidence(page, "code");
  await expect(page.locator(".markdown pre")).toHaveCSS("background-color", "rgb(226, 235, 211)");
});

test("transparent widget shadow is honored by popup menus", async ({ page }) => {
  await page.getByRole("button", { name: "Theme actions", exact: true }).click();
  await evidence(page, "shadow");
  await expect(page.getByRole("menu", { name: "Theme actions", exact: true })).toHaveCSS("box-shadow", "rgba(0, 0, 0, 0) 0px 5px 20px 0px");
});

test("forced colors keeps pointer-highlighted menu actions distinguishable", async ({ page }) => {
  await page.getByRole("button", { name: "Theme actions", exact: true }).click();
  const item = page.getByRole("menuitem", { name: "Save changes", exact: true });
  await item.hover();
  await evidence(page, "forced-menu");
  await expect(item).toHaveCSS("outline-style", "solid");
  await expect(item).toHaveCSS("outline-width", "1px");
});
