import { expect, test } from "./component-fixtures.ts";
import { browserName } from "./cross-engine-evidence.ts";

test.use({ browserName });

test("right-clicking the tree scrollbar preserves its scroll position", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-focus.fixture.ts");
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await tree.hover();
  const viewport = tree.locator(".vc-tree-viewport");
  const track = tree.locator(".vc-tree-scrollbar");
  await track.click({ button: "right", position: { x: 5, y: 100 } });
  expect(await viewport.evaluate(element => element.scrollTop)).toBe(0);
  await track.click({ position: { x: 5, y: 100 } });
  expect(await viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(400);
});
