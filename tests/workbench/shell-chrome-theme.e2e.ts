import { mkdirSync } from "node:fs";
import { expect, primaryActivityBar, test, waitForWorkbench, type Page } from "./fixtures.ts";

const stage = process.env.SHELL_CHROME_STAGE ?? "after";
const output = new URL("../../temp/artifacts/shell-chrome-theme/", import.meta.url).pathname;
mkdirSync(output, { recursive: true });
const fixture = "/tests/shell-audit.fixture.ts";
function call(page: Page, method: string, argument?: unknown) {
  return page.evaluate(async ({ fixture, method, argument }) => (await import(fixture))[method](argument),
    { fixture, method, argument });
}
async function start(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await expect(page.getByRole("heading", { name: "Welcome to Harness", exact: true })).toBeVisible();
  await expect(page.locator(".panel-skeleton, .files-skeleton")).toHaveCount(0);
}
function screenshot(page: Page, name: string) {
  return page.screenshot({ path: `${output}/${name}-${stage}.png`, animations: "disabled" });
}

test("status bar applies the contributed surface and text palette", async ({ page }) => {
  await start(page);
  await page.addStyleTag({ content: `:root { --vscode-statusBar-background: #562285; --vscode-statusBar-foreground: #ffffa0; --vscode-statusBar-border: #ff9100; }` });
  await call(page, "addStatus", { id: "themed", text: "Themed status", command: true });
  await screenshot(page, "status-palette");
  await expect(page.locator("footer.statusbar")).toHaveCSS("background-color", "rgb(86, 34, 133)");
  await expect(page.getByRole("button", { name: "Themed status", exact: true })).toHaveCSS("color", "rgb(255, 255, 160)");
});

test("standard status actions apply contributor hover and active colors", async ({ page }) => {
  await start(page);
  await page.addStyleTag({ content: `:root { --vscode-statusBarItem-hoverBackground: #113355; --vscode-statusBarItem-hoverForeground: #ffcc66; --vscode-statusBarItem-activeBackground: #552244; }` });
  await call(page, "addStatus", { id: "hover", text: "Themed action", command: true });
  const item = page.getByRole("button", { name: "Themed action", exact: true });
  await item.hover();
  await screenshot(page, "status-hover");
  await expect(item).toHaveCSS("background-color", "rgb(17, 51, 85)");
  await expect(item).toHaveCSS("color", "rgb(255, 204, 102)");
  await page.mouse.down();
  await expect(item).toHaveCSS("background-color", "rgb(85, 34, 68)");
  await page.mouse.up();
});

test("activity bar applies its distinct contributor palette", async ({ page }) => {
  await start(page);
  await page.addStyleTag({ content: `:root { --vscode-activityBar-background: #102a42; --vscode-activityBar-foreground: #ffee66; --vscode-activityBar-inactiveForeground: #ee9988; --vscode-activityBar-activeBackground: #413358; }` });
  const bar = primaryActivityBar(page);
  await screenshot(page, "activity-palette");
  await expect(bar).toHaveCSS("background-color", "rgb(16, 42, 66)");
  await expect(bar.getByRole("button", { name: "Conversations", exact: true })).toHaveCSS("color", "rgb(255, 238, 102)");
  await expect(bar.getByRole("button", { name: "Extensions", exact: true })).toHaveCSS("color", "rgb(238, 153, 136)");
});

test("titlebar applies the contributor chrome palette", async ({ page }) => {
  await start(page);
  await page.addStyleTag({ content: `:root { --vscode-titleBar-activeBackground: #472b17; --vscode-titleBar-activeForeground: #fff088; --vscode-titleBar-border: #cc7711; }` });
  await screenshot(page, "title-palette");
  await expect(page.locator("header.titlebar")).toHaveCSS("background-color", "rgb(71, 43, 23)");
  await expect(page.getByRole("button", { name: "Toggle primary sidebar", exact: true })).toHaveCSS("color", "rgb(255, 240, 136)");
  await expect(page.locator(".brand-mark")).toHaveCSS("background-color", "rgb(255, 240, 136)");
});

test("command center applies the contributor control palette", async ({ page }) => {
  await start(page);
  await page.addStyleTag({ content: `:root { --vscode-commandCenter-background: #184530; --vscode-commandCenter-foreground: #b5f5d5; --vscode-commandCenter-border: #77cc99; --vscode-commandCenter-activeBackground: #285740; --vscode-commandCenter-activeForeground: #ffffff; --vscode-commandCenter-activeBorder: #ffffff; }` });
  const center = page.getByRole("button", { name: "Open command palette", exact: true });
  await screenshot(page, "command-center-palette");
  await expect(center).toHaveCSS("background-color", "rgb(24, 69, 48)");
  await expect(center).toHaveCSS("color", "rgb(181, 245, 213)");
  await center.hover();
  await expect(center).toHaveCSS("background-color", "rgb(40, 87, 64)");
});


for (const position of ["top", "bottom"] as const) {
  test(`horizontal ${position} activity views use their contributed palette`, async ({ page }) => {
    await start(page);
    await page.evaluate(async (position) => (await import("/tests/shell-round3.fixture.ts")).setLocation(position), position);
    await page.addStyleTag({ content: `:root { --vscode-activityBarTop-background: #123c38; --vscode-activityBarTop-foreground: #eeff99; --vscode-activityBarTop-inactiveForeground: #88ddcc; --vscode-activityBarTop-activeBackground: #345535; }` });
    const bar = primaryActivityBar(page);
    await screenshot(page, `activity-${position}-palette`);
    await expect(bar).toHaveCSS("background-color", "rgb(18, 60, 56)");
    await expect(bar.getByRole("button", { name: "Conversations", exact: true })).toHaveCSS("color", "rgb(238, 255, 153)");
  });
}

test("contributed status focus borders remain visible on the themed surface", async ({ page }) => {
  await start(page);
  await page.addStyleTag({ content: `:root { --vscode-statusBarItem-focusBorder: #ff9900; }` });
  await call(page, "addStatus", { id: "focus-theme", text: "Focused theme status", command: true });
  const item = page.getByRole("button", { name: "Focused theme status", exact: true });
  await item.focus();
  await screenshot(page, "status-focus-theme");
  await expect(item).toHaveCSS("outline-color", "rgb(255, 153, 0)");
});
