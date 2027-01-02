import { expect, test } from "./fixtures.ts";

test("sash highlights after 300ms hover, immediately on drag, locks drag cursor, and ignores disabled state", async ({
  page,
}) => {
  await page.goto("/");
  const sash = page.locator(".dv-sash").first();
  await expect(sash).toBeVisible();
  const box = (await sash.boundingBox())!;

  await page.mouse.move(box.x + box.width / 2, box.y + 150);
  await expect(sash).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.waitForTimeout(450);
  await expect(sash).toHaveCSS("background-color", "rgb(0, 127, 212)");

  await page.mouse.move(100, 150);
  await expect(sash).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

  await page.mouse.move(box.x + box.width / 2, box.y + 150);
  await page.mouse.down();
  await expect(sash).toHaveClass(/dv-sash-active/);
  await expect(sash).toHaveCSS("background-color", "rgb(0, 127, 212)");
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).cursor))
    .toMatch(/^(col-resize|ew-resize)$/);

  await page.mouse.move(80, box.y + 150, { steps: 6 });
  await expect(sash).toHaveClass(/dv-minimum/);
  await expect(sash).toHaveClass(/dv-sash-active/);
  await expect(sash).toHaveCSS("background-color", "rgb(0, 127, 212)");
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).cursor))
    .toBe("e-resize");

  await page.mouse.up();
  await expect(sash).not.toHaveClass(/dv-sash-active/);
  await expect(sash).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).cursor)).toBe("auto");

  await sash.evaluate((el) => {
    el.classList.remove("dv-enabled", "dv-minimum", "dv-maximum");
    el.classList.add("dv-disabled");
  });
  const disabledBox = (await sash.boundingBox())!;
  await page.mouse.move(disabledBox.x + disabledBox.width / 2, disabledBox.y + 150);
  await page.waitForTimeout(400);
  await expect(sash).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(sash).toHaveCSS("pointer-events", "none");
});

test("hidden workbench slot sashes are not hoverable or draggable at the outer edge", async ({
  page,
}) => {
  await page.goto("/");
  const dock = page.locator(".dock-container");
  await expect(dock).toBeVisible();
  const dockBox = (await dock.boundingBox())!;

  const hiddenInnerStartSash = page.locator(
    ".dock-container .dv-split-view-container.dv-horizontal > .dv-sash-container > .dv-sash:nth-child(2)",
  );
  await expect(hiddenInnerStartSash).toBeHidden();

  await page.mouse.move(dockBox.x + 1, dockBox.y + 150);
  await page.waitForTimeout(450);
  await expect(page.locator(".dv-sash-hover")).toHaveCount(0);

  await page.mouse.down();
  await expect(page.locator(".dv-sash-active")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).cursor)).toBe("auto");
  await page.mouse.up();
});
