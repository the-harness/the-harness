import { expect, test, waitForWorkbench } from "./fixtures.ts";
import { browserName, capture } from "./cross-engine-evidence.ts";

test.use({ browserName });

test("middle-button sash dragging does not resize workbench regions", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const sash = page.locator(".dv-sash").first();
  await expect(sash).toBeVisible();
  const before = (await sash.boundingBox())!;
  await page.mouse.move(before.x + before.width / 2, before.y + 120);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(before.x + 80, before.y + 120, { steps: 8 });
  await page.mouse.up({ button: "middle" });
  await capture(page, `${browserName}-sash-middle-button`);
  expect((await sash.boundingBox())!.x).toBe(before.x);
  await page.mouse.move(before.x + before.width / 2, before.y + 120);
  await page.mouse.down();
  await page.mouse.move(before.x + 80, before.y + 120, { steps: 8 });
  await page.mouse.up();
  expect((await sash.boundingBox())!.x).toBeGreaterThan(before.x + 40);
});
