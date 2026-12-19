import { expect, test, type Page } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });
async function mount(page: Page) {
  await page.route("**/notification-content-audit", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/notification-content-audit");
  await page.evaluate(() => import("/tests/notification-content-audit.fixture.ts"));
}
async function capture(page: Page, name: string) {
  if (process.env.NOTIFICATION_CAPTURE) await page.screenshot({ path: `${process.env.NOTIFICATION_CAPTURE}/${name}.png`, animations: "disabled" });
}

test("long input instructions can scroll to their final line", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await mount(page);
  await page.getByRole("button", { name: "Open input", exact: true }).press("Enter");
  const message = page.locator(".quick-input-message");
  await page.mouse.move(160, 200);
  await page.mouse.wheel(0, 4000);
  await page.waitForTimeout(100);
  await capture(page, "input-instructions");
  const clipped = await message.evaluate(el => {
    const range = document.createRange();
    range.setStart(el.firstChild!, el.textContent!.lastIndexOf("Line 35"));
    range.setEnd(el.firstChild!, el.textContent!.length);
    const end = range.getBoundingClientRect();
    const dialog = el.closest('[role="dialog"]')!.getBoundingClientRect();
    return end.bottom > dialog.bottom;
  });
  expect(clipped).toBe(false);
});

test("input instructions preserve intentional line breaks", async ({ page }) => {
  await mount(page);
  await page.getByRole("button", { name: "Open input-lines", exact: true }).press("Enter");
  const message = page.locator(".quick-input-message");
  await capture(page, "input-line-breaks");
  const lines = await message.evaluate(el => {
    const text = el.firstChild!;
    return ["First", "Second"].map(word => {
      const start = text.textContent!.indexOf(word);
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + word.length);
      return range.getBoundingClientRect().top;
    });
  });
  expect(lines[1]).toBeGreaterThan(lines[0]!);
});
