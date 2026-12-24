import { expect, primaryActivityBar, test, waitForWorkbench, type Page } from "./fixtures.ts";

const fixture = "/tests/ux100-shell.fixture.ts";

function leftBar(page: Page) {
  return page.locator(".activity-bar.left");
}

function rightBar(page: Page) {
  return page.locator(".activity-bar.right");
}

async function setActivityBarPosition(bar: ReturnType<Page["locator"]>, page: Page, position: "Side" | "Top" | "Bottom") {
  await bar.click({ button: "right" });
  const submenu = page.getByRole("menuitem", { name: "Activity Bar Position", exact: true });
  await expect(submenu).toBeVisible();
  await submenu.focus();
  await page.keyboard.press("ArrowRight");
  const option = page.getByRole("menuitemradio", { name: position, exact: true });
  await expect(option).toBeVisible();
  await option.focus();
  await page.keyboard.press("Enter");
}

test("short workbench preserves activity targets, keeps Manage reachable, and overflows primary views", async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 170 });
  await page.goto("/");
  await waitForWorkbench(page);
  const bar = primaryActivityBar(page);
  if (process.env.SHELL_EVIDENCE) await page.screenshot({ path: process.env.SHELL_EVIDENCE });

  const buttons = bar.getByRole("button");
  await expect
    .poll(async () => {
      const heights = await buttons.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
      return heights.length ? Math.min(...heights) : 0;
    })
    .toBeGreaterThanOrEqual(44);
  await expect.poll(() => bar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect.poll(() => bar.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);

  const manage = bar.getByRole("button", { name: "Manage", exact: true });
  await expect(manage).toBeInViewport({ ratio: 1 });
  await manage.click();
  await expect(page.getByRole("menuitem", { name: "Settings", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  const more = bar.getByRole("button", { name: "Additional Views", exact: true });
  await expect(more).toBeVisible();
  await more.click();
  const searchItem = page.getByRole("menuitem", { name: "Search", exact: true });
  await expect(searchItem).toBeVisible();
  await searchItem.click();
  await expect(page.getByRole("region", { name: "Search", exact: true })).toBeVisible();
});

test("secondary vertical activity bar overflows into Additional Views and keeps active view visible", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto("/");
  await waitForWorkbench(page);

  await setActivityBarPosition(rightBar(page), page, "Side");
  const bar = rightBar(page);
  await expect(bar).not.toHaveClass(/horizontal/);

  await page.evaluate(async (path) => (await import(path)).addSecondaryViews(), fixture);

  await expect.poll(() => bar.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);
  await expect(bar.getByRole("button", { name: "Workspace view 20", exact: true })).toBeVisible();

  const more = bar.getByRole("button", { name: "Additional Views", exact: true });
  await expect(more).toBeVisible();
  await more.click();

  const overflowMenu = page.getByRole("menu", { name: "Additional Views", exact: true });
  await expect(overflowMenu).toBeVisible();
  const overflowItem = overflowMenu.getByRole("menuitem", { name: "Workspace view 10", exact: true });
  await expect(overflowItem).toBeVisible();
  await overflowItem.click();
  await expect(bar.getByRole("button", { name: "Workspace view 10", exact: true })).toBeVisible();
});

test("horizontal activity bars (top/bottom) overflow into Additional Views on both sides", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto("/");
  await waitForWorkbench(page);

  await setActivityBarPosition(leftBar(page), page, "Top");
  await setActivityBarPosition(rightBar(page), page, "Bottom");

  await page.evaluate(async (path) => {
    const mod = await import(path);
    mod.addSecondaryViews();
  }, fixture);

  // Add enough primary views to overflow the horizontal left bar as well.
  await page.evaluate(async () => {
    const [{ defineComponent, h }, { UiPrimarySidebarService }, { appScope }] = await Promise.all([
      import("vue"),
      import("@harness/ui-primary-sidebar"),
      import("/tests/app-scope.ts"),
    ]);
    const scope = appScope();
    const primary = scope.get(UiPrimarySidebarService);
    scope.run(() => {
      for (let index = 0; index < 15; index++) {
        primary.usePanel({
          id: `overflow-left-${index}`,
          title: `Left view ${index + 1}`,
          icon: "i-codicon-symbol-class",
          component: defineComponent({ render: () => h("div", `Left ${index + 1}`) }),
        });
      }
    });
    primary.open("overflow-left-14");
  });

  const left = leftBar(page);
  const right = rightBar(page);
  await expect(left).toHaveClass(/horizontal/);
  await expect(left).toHaveClass(/top/);
  await expect(right).toHaveClass(/horizontal/);
  await expect(right).toHaveClass(/bottom/);

  await expect(left.getByRole("button", { name: "Left view 15", exact: true })).toBeVisible();
  await expect(right.getByRole("button", { name: "Workspace view 20", exact: true })).toBeVisible();

  for (const [bar, itemName] of [
    [left, "Left view 10"],
    [right, "Workspace view 10"],
  ] as const) {
    await expect.poll(() => bar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    const more = bar.getByRole("button", { name: "Additional Views", exact: true });
    await expect(more).toBeVisible();
    await more.click();
    const overflowMenu = page.getByRole("menu", { name: "Additional Views", exact: true });
    await expect(overflowMenu).toBeVisible();
    const item = overflowMenu.getByRole("menuitem", { name: itemName, exact: true });
    await expect(item).toBeVisible();
    await item.click();
    await expect(bar.getByRole("button", { name: itemName, exact: true })).toBeVisible();
  }
});
