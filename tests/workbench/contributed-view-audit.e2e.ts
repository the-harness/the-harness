import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

test.setTimeout(120_000);

test.afterEach(async ({ page }, info) => {
  const directory = resolve("temp/artifacts/contributed-view-audit");
  mkdirSync(directory, { recursive: true });
  await page.evaluate(() => {
    for (const element of [document.documentElement, document.body, document.querySelector("#app")]) element?.scrollTo(0, 0);
  });
  await page.screenshot({ path: `${directory}/${info.title.replace(/\W+/g, "-")}-${process.env.UX_EVIDENCE_PHASE ?? "after"}.png` });
});
async function open(page: import("@playwright/test").Page, scenario: string) {
  await page.goto(`/tests/contributed-view-audit.fixture.html?scenario=${scenario}`);
  await page.evaluate(async () => { await import("/tests/contributed-view-audit.fixture.ts"); });
}

test("plain comment text preserves literal markdown and line breaks", async ({ page }) => {
  await open(page, "plain");
  await expect(page.locator("article")).toContainText("Use **literal** syntax and [brackets](example).");
  await expect(page.locator("article strong")).toHaveCount(1);
  await expect(page.locator(".comment-plain")).toHaveCSS("white-space", "pre-wrap");
});

test("thread refresh does not steal focus from another input", async ({ page }) => {
  await open(page, "focus");
  await page.evaluate(async () => (await import("/tests/contributed-view-audit.fixture.ts")).updateThread());
  await expect(page.locator("textarea")).toBeFocused();
  await page.getByRole("textbox", { name: "Other input" }).fill("Keep typing here");
  await page.evaluate(async () => (await import("/tests/contributed-view-audit.fixture.ts")).refreshThread());
  await expect(page.getByRole("textbox", { name: "Other input" })).toBeFocused();
});

test("long review content stays within its narrow panel", async ({ page }) => {
  await open(page, "overflow");
  const panel = page.locator(".extension-comments");
  expect(await panel.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
});

test("comments can be reached with Tab and open their keyboard menu", async ({ page }) => {
  await open(page, "keyboard");
  await page.locator(".thread-title").focus();
  await page.keyboard.press("Tab");
  await expect(page.locator("article")).toBeFocused();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu", { name: "Comment actions" })).toBeVisible();
});

test("named comment reply author remains visible", async ({ page }) => {
  await open(page, "reply-name");
  await expect(page.locator(".reply label")).toHaveText("Reply as Alice");
});

test("welcome inline commands remain inline links", async ({ page }) => {
  await open(page, "welcome");
  await expect(page.getByRole("link", { name: "Initialize" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open project" })).toBeVisible();
});

test("static and scripted webviews inherit workbench theme colors", async ({ page }) => {
  await open(page, "theme");
  await expect(page.locator("iframe")).toHaveCount(2);
  for (const frame of page.frames().filter(frame => frame.parentFrame())) {
    await expect.poll(() => frame.locator("body").evaluate(e => getComputedStyle(e).color)).toBe("rgb(191, 191, 191)");
    await expect(frame.locator("body")).toHaveClass(/vscode-dark/);
    await expect(frame.locator("button")).toHaveCSS("border-radius", "7px");
  }
  const scripted = page.frameLocator('iframe[title="scripted preview"]');
  await expect(scripted.locator("body")).toHaveAttribute("data-extension-ready", "yes");
  await expect(page.frameLocator('iframe[title="static preview"]').locator("body")).not.toHaveAttribute("data-extension-ready");
  await scripted.getByRole("textbox", { name: "Preview draft" }).fill("Keep this draft");
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await expect(scripted.locator("body")).toHaveClass(/vscode-light/);
  await expect(scripted.getByRole("textbox", { name: "Preview draft" })).toHaveValue("Keep this draft");
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await expect(scripted.locator("body")).toHaveClass(/vscode-dark/);
  await scripted.getByRole("textbox", { name: "Preview draft" }).clear();
  await expect(scripted.locator("body")).not.toHaveAttribute("data-message-count");
});
