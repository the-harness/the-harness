import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const fixture = "/tests/shell-next.fixture.ts";
const call = (page: Page, method: string, arg?: number | string) => page.evaluate(async ({ fixture, method, arg }) => (await import(fixture))[method](arg), { fixture, method, arg });
async function start(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await call(page, "prepare");
}
test.setTimeout(120_000);

test("dense panel title actions scroll without shrinking their hit targets", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 620 });
  await start(page);
  await call(page, "installViews", 20);
  const first = page.getByRole("button", { name: "Shell action 1", exact: true });
  const last = page.getByRole("button", { name: "Shell action 20", exact: true });
  await last.focus();
  expect((await first.boundingBox())!.width).toBeGreaterThanOrEqual(20);
  await expect(last).toBeInViewport({ ratio: 1 });
  const tabs = page.locator('[data-workbench-part="below"] [role="tablist"]');
  await expect(tabs).toBeInViewport({ ratio: 1 });
  expect((await tabs.boundingBox())!.width).toBeGreaterThanOrEqual(79);
});

test("dragging the panel divider preserves visible editor content", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await start(page);
  await call(page, "installViews");
  const panel = page.locator('[data-workbench-part="below"]');
  const editor = page.locator(".editor-part");
  const box = (await panel.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, 40, { steps: 10 });
  expect((await editor.boundingBox())!.height).toBeGreaterThanOrEqual(89);
  await page.mouse.up();
  await page.setViewportSize({ width: 900, height: 240 });
  await expect.poll(async () => (await editor.boundingBox())!.height).toBeGreaterThanOrEqual(89);
  await expect.poll(async () => (await panel.boundingBox())!.height).toBeGreaterThanOrEqual(89);
});

test("switching a panel externally moves focus out of its hidden content", async ({ page }) => {
  await start(page);
  await call(page, "installViews");
  await page.getByRole("textbox", { name: "Shell content 1", exact: true }).focus();
  await call(page, "selectView", 1);
  await expect(page.getByRole("textbox", { name: "Shell content 2", exact: true })).toBeFocused();
});
