import { existsSync } from "node:fs";
import { join } from "node:path";
import { readExtensionManifest } from "../../packages/vscode-ext-host/src/manifest.ts";
import { readExtensionContributions } from "../../packages/vscode-ext-host/src/contributions.ts";
import { expect, test } from "./fixtures.ts";

test("sparse high contrast themes retain control borders and selected rows across theme switches", async ({ page }) => {
  await page.route("**/high-contrast-theme-fixture", (route) =>
    route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }),
  );
  await page.goto("/high-contrast-theme-fixture");
  await page.evaluate(async () => {
    (await import("/tests/ui-quick-input-polish.fixture.ts")).mount();
    await (await import("/tests/vscode-tree-theme.fixture.ts")).installThemes([{
      id: "test.sparse-themes",
      contributes: {
        themes: [
          { id: "contrast-dark", label: "Contrast Dark", uiTheme: "hc-black", path: "dark.json" },
          { id: "contrast-light", label: "Contrast Light", uiTheme: "hc-light", path: "light.json" },
          { id: "contrast-custom", label: "Custom Contrast", uiTheme: "hc-black", path: "custom.json" },
          { id: "plain-dark", label: "Plain Dark", uiTheme: "vs-dark", path: "dark.json" },
          { id: "plain-light", label: "Plain Light", uiTheme: "vs", path: "light.json" },
        ],
      },
      resources: {
        ...Object.fromEntries(["dark.json", "light.json"].map((path) => [
          path, { contents: '{"colors":{}}', encoding: "utf8", mimeType: "application/json" },
        ])),
        "custom.json": {
          contents: JSON.stringify({ colors: {
            focusBorder: "#ff00ff",
            contrastBorder: "#336699",
            "sideBar.background": "#123456",
            "quickInputList.focusBackground": "#00000000",
            "quickInputList.focusForeground": "#ddeeaa",
            "button.background": "#00000000",
            "button.foreground": "#ccddaa",
          } }),
          encoding: "utf8", mimeType: "application/json",
        },
      },
      errors: [],
    }]);
  });
  await page.getByRole("button", { name: "Open multiple picker", exact: true }).click();
  const input = page.getByRole("combobox", { name: "Choose a candidate" });
  const confirm = page.getByRole("button", { name: "OK", exact: true });

  for (const theme of [
    { id: "contrast-dark", mode: "dark", foreground: "rgb(255, 255, 255)", border: "rgb(111, 195, 223)", focus: "rgb(243, 133, 24)" },
    { id: "contrast-custom", mode: "dark", foreground: "rgb(255, 255, 255)", border: "rgb(51, 102, 153)", focus: "rgb(255, 0, 255)", activeForeground: "rgb(221, 238, 170)", buttonForeground: "rgb(204, 221, 170)" },
    { id: "plain-light", mode: "light", foreground: "rgb(32, 32, 32)", border: "rgb(216, 216, 216)", focus: "rgb(0, 105, 204)" },
    { id: "contrast-light", mode: "light", foreground: "rgb(41, 41, 41)", border: "rgb(15, 74, 133)", focus: "rgb(0, 107, 189)" },
    { id: "plain-dark", mode: "dark", foreground: "rgb(191, 191, 191)", border: "rgb(51, 53, 54)", focus: "rgb(57, 148, 188)" },
  ]) {
    await page.evaluate(async (id) =>
      (await import("/tests/vscode-tree-theme.fixture.ts")).selectTheme(id), theme.id);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme.mode);
    await expect(page.locator("body")).toHaveCSS("color", theme.foreground);
    await expect(input).toHaveCSS("border-color", theme.focus);
    await input.press("ArrowDown");
    const active = page.locator(".quick-input-item.active");
    await expect(active).toBeInViewport();
    if (theme.id.startsWith("contrast")) {
      await expect(active).toHaveCSS("outline-color", theme.focus);
      await expect(active).toHaveCSS("outline-style", "solid");
      await expect(active).toHaveCSS("color", theme.activeForeground ?? theme.foreground);
      await expect(confirm).toHaveCSS("border-color", theme.border);
      await expect(confirm).toHaveCSS("color", theme.buttonForeground ?? "rgb(255, 255, 255)");
      if (theme.id === "contrast-custom") {
        expect(await page.locator("html").evaluate((element) => ({
          surface: element.style.getPropertyValue("--surface"),
          selected: element.style.getPropertyValue("--quick-input-focus-bg"),
          button: element.style.getPropertyValue("--button"),
        }))).toEqual({ surface: "#123456", selected: "#00000000", button: "#00000000" });
      }
    } else {
      await expect(active).toHaveCSS("outline-color", "rgba(0, 0, 0, 0)");
      expect(await page.locator("html").evaluate((element) =>
        element.style.getPropertyValue("--vscode-contrastBorder"))).toBe("");
    }
  }
  await confirm.click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Open multiple picker", exact: true })).toBeFocused();

  await page.goto("/");
  await expect(page.locator("#app[data-v-app] .app-shell")).toBeVisible();
  await page.evaluate(async () => {
    await (await import("/tests/vscode-tree-theme.fixture.ts")).installThemes([{
      id: "test.contrast-theme",
      contributes: {
        themes: [{ id: "contrast-dark", label: "Contrast Dark", uiTheme: "hc-black", path: "theme.json" }],
      },
      resources: { "theme.json": { contents: '{"colors":{}}', encoding: "utf8", mimeType: "application/json" } },
      errors: [],
    }]);
    (await import("/tests/vscode-tree-theme.fixture.ts")).selectTheme("contrast-dark");
  });
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  const commands = page.getByRole("dialog", { name: "Quick Access", exact: true });
  await commands.getByRole("combobox").press("ArrowDown");
  await expect(commands.getByRole("option", { selected: true })).toHaveCSS("outline-color", "rgb(243, 133, 24)");
});

test("official high contrast dark and light themes keep defaults and clear them on exit", async ({ page }) => {
  const directory = join(process.env.HARNESS_VSCODE_EXTENSIONS_DIR ?? "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions", "theme-defaults");
  test.skip(!existsSync(join(directory, "package.json")), "Requires installed official themes");
  const snapshots = await readExtensionContributions([(await readExtensionManifest(directory))!]);
  await page.goto("/");
  await expect(page.locator("#app[data-v-app] .app-shell")).toBeVisible();
  await page.evaluate(async (snapshots) =>
    (await import("/tests/vscode-tree-theme.fixture.ts")).installThemes(snapshots), snapshots);
  for (const theme of [
    { id: "Default High Contrast", background: "rgb(0, 0, 0)", foreground: "rgb(255, 255, 255)", focus: "rgb(243, 133, 24)" },
    { id: "Light 2026", background: "rgb(255, 255, 255)", foreground: "rgb(32, 32, 32)" },
    { id: "Default High Contrast Light", background: "rgb(255, 255, 255)", foreground: "rgb(41, 41, 41)", focus: "rgb(0, 107, 189)" },
    { id: "Dark 2026", background: "rgb(18, 19, 20)", foreground: "rgb(191, 191, 191)" },
  ]) {
    await page.evaluate(async (id) =>
      (await import("/tests/vscode-tree-theme.fixture.ts")).selectTheme(id), theme.id);
    await expect(page.locator("body")).toHaveCSS("background-color", theme.background);
    await expect(page.locator("body")).toHaveCSS("color", theme.foreground);
    await page.getByRole("button", { name: "Open command palette", exact: true }).click();
    const selected = page.getByRole("option", { selected: true });
    await expect(selected).toHaveCSS("outline-color", theme.focus ?? "rgba(0, 0, 0, 0)");
    await page.keyboard.press("Escape");
  }
});
