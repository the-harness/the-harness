import { expect, test } from "./component-fixtures.ts";
import { browserName } from "./cross-engine-evidence.ts";

test.use({ browserName });

test("tree wheel handling leaves Control zoom gestures to the browser", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-focus.fixture.ts");
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await tree.hover();
  await tree.evaluate(element => {
    const events: { prevented: boolean; trusted: boolean }[] = [];
    (window as unknown as { zoomWheelEvents: typeof events }).zoomWheelEvents = events;
    element.addEventListener("wheel", event => {
      if ((event as WheelEvent).ctrlKey) setTimeout(() => {
        events.push({ prevented: event.defaultPrevented, trusted: event.isTrusted });
      }, 0);
    }, { capture: true });
  });
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 180);
  await page.keyboard.up("Control");
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { zoomWheelEvents: unknown[] }).zoomWheelEvents.length)).toBeGreaterThan(0);
  expect(await page.evaluate(() =>
    (window as unknown as { zoomWheelEvents: unknown[] }).zoomWheelEvents))
    .toEqual([{ prevented: false, trusted: true }]);
});
