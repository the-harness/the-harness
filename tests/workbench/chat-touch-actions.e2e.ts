import { expect, test } from "./component-fixtures.ts";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, permissions: ["clipboard-read", "clipboard-write"] });

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/empty.html");
  await page.evaluate(async () =>
    (await import("/tests/chat-touch-actions.fixture.ts")).mountTouchChat(),
  );
});

test("table actions stay clear of headers before and after touch activation", async ({ page }) => {
  const toolbar = page.getByRole("toolbar", { name: "Table actions" });
  const wrapper = page.locator(".table-node-wrapper");
  const top = await wrapper.evaluate((el) => el.getBoundingClientRect().top);
  await expect.poll(() => toolbar.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(top);
  await page.locator("table").tap();
  await expect.poll(() => wrapper.evaluate((el) => el.getBoundingClientRect().top)).toBe(top);
  await expect(toolbar).toHaveCSS("opacity", "1");
});

test("touch users can discover and copy prompts, responses and tables on the first tap", async ({ page }) => {
  await expect(page.locator(".prompt-actions").first()).toHaveCSS("opacity", "1");
  await expect(page.locator(".a-msg-ft")).toHaveCSS("opacity", "1");
  await expect(page.locator(".md-table-actions")).toHaveCSS("opacity", "1");
  await page.getByRole("button", { name: "Copy prompt", exact: true }).first().tap();
  await expect(page.getByRole("button", { name: "Prompt copied", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Copy response", exact: true }).tap();
  await expect(page.getByRole("button", { name: "Response copied", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Copy as Markdown", exact: true }).tap();
  await expect(page.getByRole("button", { name: "Markdown copied", exact: true })).toBeVisible();
});
