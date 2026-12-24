import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const primaryToggle = (page: Page) => page.getByRole("button", { name: "Toggle primary sidebar", exact: true });
const secondaryToggle = (page: Page) => page.getByRole("button", { name: "Toggle workspace panel", exact: true });
const primaryPane = (page: Page) => page.locator('[data-workbench-part="left"]');
const secondaryPane = (page: Page) => page.locator('[data-workbench-part="right"]');
const horizontalSashes = (page: Page) =>
  page.locator(".dock-container .dv-split-view-container.dv-horizontal > .dv-sash-container > .dv-sash");

async function openWorkbench(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  const search = page.getByRole("combobox", { name: "Search commands", exact: true });
  await search.fill(">New conversation");
  await search.press("Enter");
  await expect(primaryPane(page)).toBeVisible();
  await expect(secondaryPane(page)).toBeVisible();
}

test("dragging left and right sidebar sashes past half minimum width collapses them and preserves their widths", async ({
  page,
}) => {
  await openWorkbench(page);

  await expect(primaryToggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect(secondaryToggle(page)).toHaveAttribute("aria-pressed", "true");

  const leftInitialWidth = (await primaryPane(page).boundingBox())!.width;
  const rightInitialWidth = (await secondaryPane(page).boundingBox())!.width;

  const leftSash = horizontalSashes(page).first();
  const leftBox = (await leftSash.boundingBox())!;
  await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + 150);
  await page.mouse.down();
  await page.mouse.move(leftBox.x - leftInitialWidth + 50, leftBox.y + 150, { steps: 10 });
  await expect
    .poll(() => primaryPane(page).evaluate((el) => el.closest(".dv-view")!.getBoundingClientRect().width))
    .toBe(0);
  await page.mouse.up();

  await expect(primaryToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(primaryPane(page)).toHaveAttribute("inert", "");
  await expect(leftSash).toHaveClass(/dv-disabled/);

  await primaryToggle(page).click();
  await expect(primaryToggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect(primaryPane(page)).toBeVisible();
  await expect
    .poll(async () => (await primaryPane(page).boundingBox())!.width)
    .toBeCloseTo(leftInitialWidth, 0);

  const rightSash = horizontalSashes(page).nth(2);
  const rightBox = (await rightSash.boundingBox())!;
  await page.mouse.move(rightBox.x + rightBox.width / 2, rightBox.y + 150);
  await page.mouse.down();
  await expect(rightSash).toHaveClass(/dv-sash-active/);
  await page.mouse.move(rightBox.x + rightInitialWidth - 50, rightBox.y + 150, { steps: 10 });
  await expect
    .poll(() => secondaryPane(page).evaluate((el) => el.closest(".dv-view")!.getBoundingClientRect().width))
    .toBe(0);
  await page.mouse.up();

  await expect(secondaryToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(secondaryPane(page)).toHaveAttribute("inert", "");
  await expect(rightSash).toHaveClass(/dv-disabled/);

  await secondaryToggle(page).click();
  await expect(secondaryToggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect(secondaryPane(page)).toBeVisible();
  await expect
    .poll(async () => (await secondaryPane(page).boundingBox())!.width)
    .toBeCloseTo(rightInitialWidth, 0);
});

test("dragging a sidebar sash past collapse threshold and back before release keeps it open", async ({
  page,
}) => {
  await openWorkbench(page);

  const leftInitialWidth = (await primaryPane(page).boundingBox())!.width;
  const leftSash = horizontalSashes(page).first();
  const leftBox = (await leftSash.boundingBox())!;

  await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + 150);
  await page.mouse.down();
  await page.mouse.move(leftBox.x - leftInitialWidth + 50, leftBox.y + 150, { steps: 8 });
  await expect
    .poll(() => primaryPane(page).evaluate((el) => el.closest(".dv-view")!.getBoundingClientRect().width))
    .toBe(0);

  await page.mouse.move(leftBox.x + 20, leftBox.y + 150, { steps: 8 });
  await expect
    .poll(() => primaryPane(page).evaluate((el) => el.closest(".dv-view")!.getBoundingClientRect().width))
    .toBeGreaterThan(leftInitialWidth);
  await page.mouse.up();

  await expect(primaryToggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect(primaryPane(page)).toBeVisible();
  expect((await primaryPane(page).boundingBox())!.width).toBeGreaterThan(leftInitialWidth);
});
