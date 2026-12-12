import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("short windows share height between editor and bottom panel and restore the saved panel size", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 700 });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Toggle bottom panel", exact: true }).click();
  const panel = page.locator('[data-workbench-part="below"]');
  const editor = page.locator(".editor-part");
  await expect(panel).toBeVisible();
  await expect.poll(async () => (await panel.boundingBox())?.height).toBe(190);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("harness.layout.v2") ?? "null")?.height)).toBe(190);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("harness.layout.v2")!).height);

  await page.setViewportSize({ width: 844, height: 180 });
  await expect.poll(() => page.locator(".workbench-body").evaluate((element) => element.clientHeight)).toBe(123);
  await expect.poll(async () => {
    const editorBox = (await editor.boundingBox())!;
    const panelBox = (await panel.boundingBox())!;
    return editorBox.height > 35 && panelBox.height > 35 &&
      Math.abs(editorBox.height - panelBox.height) <= 1;
  }).toBe(true);
  const panelBox = (await panel.boundingBox())!;
  expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(158);
  await expect(page.locator("footer.statusbar")).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("harness.layout.v2")!).height)).toBe(saved);

  await page.setViewportSize({ width: 844, height: 260 });
  await expect.poll(async () => (await editor.boundingBox())?.height).toBe(90);
  await expect.poll(async () => (await panel.boundingBox())?.height).toBe(113);
  await page.setViewportSize({ width: 844, height: 700 });
  await expect.poll(async () => (await panel.boundingBox())?.height).toBe(190);
});
