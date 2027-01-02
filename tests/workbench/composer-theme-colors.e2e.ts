import { expect, test } from "./component-fixtures.ts";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 430 });
  await page.goto("/tests/mount.html?entry=/tests/composer-theme-colors.fixture.ts");
  await expect(page.getByRole("textbox", { name: "Message Harness", exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const theme = await import("/tests/vscode-tree-theme.fixture.ts");
    await theme.installThemes([{
      id: "composer.light-colors",
      contributes: { themes: [{ id: "composer-light-colors", label: "Composer Light Colors", uiTheme: "vs", path: "theme.json" }] },
      resources: { "theme.json": { contents: JSON.stringify({ colors: {
        "editor.background": "#fffaf0",
        foreground: "#27272a",
        "editor.foreground": "#27272a",
        "button.background": "#fff1ce",
        "button.foreground": "#292524",
        "button.hoverBackground": "#ffe8ad",
        "list.inactiveSelectionBackground": "#132f49",
        "list.inactiveSelectionForeground": "#fff4cc",
      } }), encoding: "utf8", mimeType: "application/json" } },
      errors: [],
    }]);
    theme.selectTheme("composer-light-colors");
  });
});

test("composer send actions use the contributed primary button foreground", async ({ page }) => {
  const send = page.getByRole("button", { name: "Send now", exact: true });
  await expect(send).toHaveCSS("color", "rgb(41, 37, 36)");
  await send.hover();
  await expect(send).toHaveCSS("color", "rgb(41, 37, 36)");
  await expect(send).toHaveCSS("background-color", "rgb(255, 232, 173)");
});

test("finishing a queue edit uses the contributed primary button foreground", async ({ page }) => {
  await page.getByRole("button", { name: "Edit queued message 1: Review the queued request", exact: true }).click();
  const done = page.getByRole("button", { name: "Finish editing", exact: true });
  await expect(done).toHaveCSS("color", "rgb(41, 37, 36)");
  await done.hover();
  await expect(done).toHaveCSS("color", "rgb(41, 37, 36)");
});

test("the queue row being edited uses its selection foreground", async ({ page }) => {
  await page.getByRole("button", { name: "Edit queued message 1: Review the queued request", exact: true }).click();
  await expect(page.locator(".pending-item.editing .pending-text")).toHaveCSS("color", "rgb(255, 244, 204)");
});
