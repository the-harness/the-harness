import { expect, test } from "./component-fixtures.ts";

test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 664 } });

test("tree scrollbar follows the entire touch drag", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Touch swipes use the Chromium DevTools protocol");
  await page.goto("/tests/mount.html?entry=/tests/tree-focus.fixture.ts");
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const viewport = tree.locator(".vc-tree-viewport");
  await tree.getByRole("treeitem", { name: /^Conversation 2,/ }).tap();
  await viewport.evaluate((element) => {
    element.scrollTop = 1;
  });
  await expect(tree.locator(".vc-tree-scrollbar")).toHaveCSS("pointer-events", "auto");
  const thumb = (await tree.locator(".vc-tree-thumb").boundingBox())!;
  const x = thumb.x + thumb.width / 2;
  const y = thumb.y + thumb.height / 2;
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    for (let step = 1; step <= 10; step++) {
      await session.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: y + step * 10 }],
      });
      await page.waitForTimeout(25);
    }
  } finally {
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await session.detach();
  }
  const maxScroll = await viewport.evaluate((element) => element.scrollHeight - element.clientHeight);
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(maxScroll * 0.8);
  await expect(tree.locator(".vc-tree-thumb.active")).toHaveCount(0);
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`tree rows allow native touch scrolling and selection (${reducedMotion})`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Touch swipes use the Chromium DevTools protocol");
    await page.emulateMedia({ reducedMotion });
    await page.goto("/tests/mount.html?entry=/tests/tree-focus.fixture.ts");
    const tree = page.getByRole("tree", { name: "Conversations", exact: true });
    const viewport = tree.locator(".vc-tree-viewport");
    const row = tree.getByRole("treeitem", { name: /^Conversation 4,/ });
    const bounds = (await row.boundingBox())!;
    const x = bounds.x + 100;
    const y = bounds.y + bounds.height / 2;
    const session = await page.context().newCDPSession(page);
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    for (let step = 1; step <= 10; step++) {
      await session.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: y - step * 10 }],
      });
      await page.waitForTimeout(25);
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await session.detach();
    await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(30);
    await expect(tree.getByRole("treeitem", { name: "Workspace", exact: true })).toHaveClass(/sticky/);

    const firstVisibleId = await viewport.evaluate((element) => {
      const { x, y } = element.getBoundingClientRect();
      return document.elementFromPoint(x + 100, y + 33)?.closest("[data-id]")?.getAttribute("data-id");
    });
    expect(firstVisibleId).toBeTruthy();
    const visibleRow = tree.locator(`[data-id="${firstVisibleId}"]`);
    await visibleRow.tap();
    await expect(visibleRow).toHaveAttribute("aria-selected", "true");
    await expect(tree).toHaveAttribute("aria-activedescendant", (await visibleRow.getAttribute("id"))!);
  });
}
