import { expect, test } from "./component-fixtures.ts";

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/empty.html");
  await page.evaluate(() => import("/tests/quick-input-next.fixture.ts"));
});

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
    outcomes.push(prevented);
    await page.keyboard.press("Escape");
  }
  expect(outcomes).toEqual([true, true]);
});
