import { expect, test } from "./component-fixtures.ts";

test.beforeEach(async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/tests/empty.html");
  await page.evaluate(async () => {
    (await import("/tests/ui-quick-input-polish.fixture.ts")).mount();
    const themes = await import("/tests/vscode-tree-theme.fixture.ts");
    await themes.installThemes([{
      id: "test.count-badge-theme",
      contributes: {
        themes: [{ id: "count-badge-light", label: "Badge Light Contrast", uiTheme: "hc-light", path: "light.json" }],
      },
      resources: {
        "light.json": {
          contents: JSON.stringify({ colors: {
            "button.background": "#00000000",
            "badge.background": "#0f4a85",
            "badge.foreground": "#ffffff",
          } }),
          encoding: "utf8",
          mimeType: "application/json",
        },
      },
      errors: [],
    }]);
    themes.selectTheme("count-badge-light");
  });
  await page.getByRole("button", { name: "Open multiple picker", exact: true }).click();
});

test("the selected-count badge uses readable colors in a light high contrast theme", async ({ page }) => {
  const picker = page.getByRole("dialog", { name: "Choose a candidate" });
  const count = picker.getByText("1 Selected", { exact: true });
  await expect(count).toBeVisible();
  await expect(count).toHaveCSS("background-color", "rgb(15, 74, 133)");
  await expect(count).toHaveCSS("color", "rgb(255, 255, 255)");
});

test("a transparent primary button keeps its label visible in a light high contrast theme", async ({ page }) => {
  const picker = page.getByRole("dialog", { name: "Choose a candidate" });
  const confirm = picker.getByRole("button", { name: "OK", exact: true });
  await expect(confirm).toBeVisible();
  await expect(confirm).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(confirm).toHaveCSS("color", "rgb(41, 41, 41)");
});
