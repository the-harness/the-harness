import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

test.beforeEach(async ({ page }) => {
  await page.route("**/quick-input-next", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/quick-input-next");
  await page.evaluate(() => import("/tests/quick-input-next.fixture.ts"));
});

async function capture(page: Page, id: string) {
  if (!process.env.QUICK_INPUT_CAPTURE) return;
  mkdirSync(process.env.QUICK_INPUT_CAPTURE, { recursive: true });
  await page.screenshot({ path: `${process.env.QUICK_INPUT_CAPTURE}/${id}.png` });
}

test("action and context menus suppress the browser context menu on their surface", async ({ page }) => {
  const outcomes: boolean[] = [];
  for (const kind of ["action", "context"]) {
    if (kind === "action") await page.getByRole("button", { name: "Candidate actions", exact: true }).click();
    else await page.getByRole("button", { name: "Context target", exact: true }).click({ button: "right" });
    const item = page.getByRole("menuitem", { name: "Open candidate", exact: true });
    const prevented = await item.evaluate(element => {
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    });
    await capture(page, `${kind}-menu-contextmenu`);
    outcomes.push(prevented);
    await page.keyboard.press("Escape");
  }
  expect(outcomes).toEqual([true, true]);
});
