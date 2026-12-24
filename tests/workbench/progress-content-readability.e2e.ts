import { expect, test } from "./fixtures.ts";
import { capture, mount } from "./notification-next.fixture.ts";

test.use({ webServerFromWorkspaceRoot: true });

test("progress messages preserve separate status lines", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 430 });
  await mount(page);
  await page.evaluate(async () => (await import("/tests/notification-next.fixture.ts")).startProgress(
    "deploy", "Deploy project", "Download complete\nVerification failed\nRead the server log",
  ));
  const message = page.locator(".extension-progress-message");
  await capture(page, "progress-lines");
  await expect(message).toHaveCSS("white-space", "pre-wrap");
  expect(await message.evaluate(el => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))).toBeGreaterThanOrEqual(3);
});

test("long progress content leaves the Cancel label on one line", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await mount(page);
  await page.evaluate(async () => (await import("/tests/notification-next.fixture.ts")).startProgress(
    "scan", "Scan workspace", "Reading files in the project source directory before checking the dependency graph.",
  ));
  const cancel = page.getByRole("button", { name: "Cancel Scan workspace", exact: true });
  await capture(page, "progress-cancel-label");
  expect(await cancel.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight);
  })).toBeLessThan(1.5);
  const heading = page.locator(".extension-progress-heading");
  expect(await heading.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await cancel.press("Enter");
  await expect(page.getByRole("progressbar", { name: "Scan workspace" })).toHaveCount(0);
});
