import { expect, test } from "./fixtures.ts";

test("sidebars and dockview editor area fill the full workbench body height", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");

  const leftSidebar = page.getByRole("region", { name: "Conversations", exact: true });
  const rightSidebar = page.getByRole("region", { name: "Files", exact: true });
  const editorPart = page.locator(".editor-part");
  const dockview = page.locator(".dockview");
  const body = page.locator(".workbench-body");

  await expect(leftSidebar).toBeVisible();
  await expect(rightSidebar).toBeVisible();
  await expect(editorPart).toBeVisible();
  await expect(dockview).toBeVisible();

  const bodyBox = (await body.boundingBox())!;
  const leftBox = (await leftSidebar.boundingBox())!;
  const rightBox = (await rightSidebar.boundingBox())!;
  const editorBox = (await editorPart.boundingBox())!;
  const dockviewBox = (await dockview.boundingBox())!;

  expect(bodyBox.height).toBeGreaterThan(500);
  expect(leftBox.height).toBeCloseTo(bodyBox.height, 0);
  expect(rightBox.height).toBeCloseTo(bodyBox.height, 0);
  expect(editorBox.height).toBeCloseTo(bodyBox.height, 0);
  expect(dockviewBox.height).toBeCloseTo(bodyBox.height, 0);
  await expect(dockview.locator(".dv-groupview")).toBeVisible();
});
