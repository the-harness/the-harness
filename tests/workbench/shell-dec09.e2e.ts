import { mkdirSync } from "node:fs";
import { expect, primaryActivityBar, test, waitForWorkbench, type Page } from "./fixtures.ts";

const output = process.env.SHELL_DEC09_OUT ??
  new URL("../../temp/artifacts/web-ux-dec09/shell/", import.meta.url).pathname;
const stage = process.env.SHELL_DEC09_STAGE ?? "after";
const fixture = "/tests/shell-dec09.fixture.ts";
mkdirSync(output, { recursive: true });
test.setTimeout(120_000);

function call(page: Page, method: string, argument?: unknown) {
  return page.evaluate(
    async ({ fixture, method, argument }) => (await import(fixture))[method](argument),
    { fixture, method, argument },
  );
}

function screenshot(page: Page, name: string) {
  return page.screenshot({
    path: `${output}/${name}-${stage}.png`,
    animations: "disabled",
    ...(name === "forced-brand" ? { clip: { x: 0, y: 0, width: 120, height: 36 } } : {}),
  });
}

async function start(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await expect(page.getByRole("heading", { name: "Welcome to Harness", exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

test("multiline status tooltips stay within a short viewport and allow scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 320 });
  await start(page);
  await call(page, "addStatus", {
    id: "long",
    text: "Build status",
    tooltip: Array.from({ length: 60 }, (_, index) => `Build detail ${index + 1}`).join("\n"),
  });
  await page.getByText("Build status", { exact: true }).hover();
  const tooltip = page.locator(".workbench-status-tooltip");
  await expect(tooltip).toBeVisible();
  await screenshot(page, "tooltip-height");
  const bounds = (await tooltip.boundingBox())!;
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(320);
  expect(await tooltip.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await tooltip.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  expect(await tooltip.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
});

for (const background of ["warning", "error"] as const) {
  test(`${background} status actions use the theme hover foreground`, async ({ page }) => {
    await start(page);
    await page.addStyleTag({ content: `:root {
      --vscode-statusBarItem-${background}HoverBackground: #ffffff;
      --vscode-statusBarItem-${background}HoverForeground: #000000;
    }` });
    await call(page, "addStatus", {
      id: background, text: `Review ${background}`, command: background, background,
    });
    const entry = page.getByRole("button", { name: `Review ${background}`, exact: true });
    await entry.hover();
    await screenshot(page, `${background}-hover-foreground`);
    await expect(entry).toHaveCSS("color", "rgb(0, 0, 0)");
  });
}

for (const position of ["top", "bottom", "hidden"] as const) {
  test(`moving the activity bar to ${position} externally preserves keyboard focus`, async ({ page }) => {
    await start(page);
    await primaryActivityBar(page).getByRole("button", { name: "Extensions", exact: true }).focus();
    await call(page, "setPosition", position);
    await screenshot(page, `activity-${position}-focus`);
    const target = position === "hidden"
      ? page.getByRole("button", { name: "Manage", exact: true })
      : primaryActivityBar(page).getByRole("button", { name: "Extensions", exact: true });
    await expect(target).toBeFocused();
  });
}

for (const part of ["left", "right"] as const) {
  test(`keyboard activation enters the ${part} view content`, async ({ page }) => {
    await start(page);
    await call(page, "addViews");
    const button = page.getByRole("button", { name: `Audit ${part} view`, exact: true });
    await button.focus();
    await button.press("Enter");
    await screenshot(page, `activity-${part}-activation`);
    await expect(page.getByRole("textbox", { name: `Audit ${part} input`, exact: true })).toBeFocused();
  });
}

test("status slot inputs keep native caret navigation", async ({ page }) => {
  await start(page);
  await call(page, "addStatusInput");
  const input = page.getByRole("textbox", { name: "Status filter", exact: true });
  await input.fill("status");
  await input.press("ArrowLeft");
  await screenshot(page, "status-input-caret");
  await expect(input).toBeFocused();
  expect(await input.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(5);
});

test("status tooltips use an opaque surface and preserve line breaks", async ({ page }) => {
  await start(page);
  await call(page, "addStatus", {
    id: "multiline", text: "Server details", tooltip: "Host: local\nState: connected",
  });
  await page.getByText("Server details", { exact: true }).hover();
  const tooltip = page.locator(".workbench-status-tooltip");
  await expect(tooltip).toBeVisible();
  await screenshot(page, "tooltip-surface");
  expect(await tooltip.evaluate((element) => getComputedStyle(element).backgroundColor))
    .not.toBe("rgba(0, 0, 0, 0)");
  expect((await tooltip.boundingBox())!.height).toBeGreaterThan(35);
});

test("narrow sidebar reveal skips disabled content controls", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await start(page);
  await call(page, "addViews");
  await page.evaluate(async () => (await import("/tests/shell-audit.fixture.ts")).openButtonEditor());
  await page.getByRole("button", { name: "Editor action", exact: true }).focus();
  await call(page, "openView", "left");
  await screenshot(page, "narrow-disabled-first");
  await expect(page.getByRole("textbox", { name: "Audit left input", exact: true })).toBeFocused();
});

test("brand mark stays visible with system forced colors", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await start(page);
  await screenshot(page, "forced-brand");
  expect(await page.locator(".brand-mark").evaluate((element) =>
    getComputedStyle(element).backgroundColor ===
    getComputedStyle(element.closest(".titlebar")!).backgroundColor,
  )).toBe(false);
});
