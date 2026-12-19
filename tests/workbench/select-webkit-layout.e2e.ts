import { mkdir } from "node:fs/promises";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test.use({ browserName: "webkit", hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

test("WebKit select popups reserve the check column when measuring short option labels", async ({ page }) => {
  await page.route("**/select-webkit-layout-fixture", (route) => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div>',
  }));
  await page.goto("/select-webkit-layout-fixture");
  await page.evaluate(() => import("/tests/select-webkit-layout.fixture.ts"));
  const trigger = page.getByRole("combobox", { name: "Color theme", exact: true });
  await trigger.tap();
  const list = page.getByRole("listbox", { name: "Color theme", exact: true });
  await expect(list).toBeVisible();
  if (process.env.WEBKIT_EVIDENCE) await page.screenshot({
    path: `${process.env.WEBKIT_EVIDENCE}/compact-select-${process.env.WEBKIT_BASELINE ? "before" : "after"}.png`,
  });
  const system = list.getByRole("option", { name: "System", exact: true });
  const lineHeight = await system.evaluate((element) => element.getBoundingClientRect().height);
  for (const label of ["Dark 2026", "Light 2026"]) {
    await expect.poll(() => list.getByRole("option", { name: label, exact: true })
      .evaluate((element) => element.getBoundingClientRect().height)).toBe(lineHeight);
  }
  await list.getByRole("option", { name: "Dark 2026", exact: true }).tap();
  await expect(trigger).toHaveText("Dark 2026");
  await page.setViewportSize({ width: 844, height: 390 });
  await trigger.tap();
  await expect(list).toBeInViewport({ ratio: 1 });
  await list.getByRole("option", { name: "Light 2026", exact: true }).tap();
  await expect(trigger).toHaveText("Light 2026");
});

test("WebKit workspace filters keep a fitting long workspace name on one line", async ({ page }, info) => {
  const root = info.outputPath("workspace");
  const name = "Release notes and deployment checklist for developers";
  await mkdir(root, { recursive: true });
  await page.goto("/");
  await waitForWorkbench(page);
  const id = await page.evaluate(async ({ root, name }) =>
    (await import("/tests/select-webkit-workbench.fixture.ts")).createWorkspace(root, name),
  { root, name });
  try {
    await page.keyboard.press("ControlOrMeta+Shift+f");
    const details = page.getByRole("button", { name: "Toggle Search Details", exact: true });
    if (await details.getAttribute("aria-expanded") === "false") await details.tap();
    const trigger = page.getByRole("combobox", { name: "Workspace filter", exact: true });
    await trigger.tap();
    const list = page.getByRole("listbox", { name: "Workspace filter", exact: true });
    const item = list.getByRole("option", { name, exact: true });
    await expect(item).toBeVisible();
    if (process.env.WEBKIT_EVIDENCE) await page.screenshot({
      path: `${process.env.WEBKIT_EVIDENCE}/workspace-select-${process.env.WEBKIT_BASELINE ? "before" : "after"}.png`,
    });
    await expect.poll(() => item.evaluate((element) => {
      const label = element.querySelector(".select-box-label")!;
      return label.getBoundingClientRect().height / parseFloat(getComputedStyle(label).lineHeight);
    })).toBe(1);
    await item.tap();
    await page.keyboard.press("Escape");
    await expect(trigger).toHaveText(name);
  } finally {
    await page.evaluate(async (id) =>
      (await import("/tests/select-webkit-workbench.fixture.ts")).removeWorkspace(id), id);
  }
});
