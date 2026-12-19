import { expect, test } from "./fixtures.ts";
import { capture, fixture, image, open } from "./composer-next-helpers.ts";

test("retrying an attachment returns focus to message entry", async ({ page }) => {
  const input = await open(page);
  await page.locator('.composer input[type="file"]').setInputFiles(image("retry.png"));
  const retry = page.getByRole("button", { name: "Retry image upload", exact: true });
  await expect(retry).toBeVisible();
  await fixture(page, "allowUploads");
  await retry.click();
  await expect(retry).toHaveCount(0);
  await capture(page, "attachment-retry-focus");
  await expect(input).toBeFocused();
});

test("parallel attachment uploads preserve the selected image order", async ({ page }) => {
  await open(page);
  await fixture(page, "holdUploads");
  await page.locator('.composer input[type="file"]').setInputFiles([image("first.png"), image("second.png")]);
  await expect.poll(() => fixture(page, "uploadRequestCount")).toBe(2);
  await fixture(page, "finishSecondUpload");
  await expect.poll(() => fixture(page, "draftImageNames")).toEqual(["second.png"]);
  await fixture(page, "finishFirstUpload");
  await expect(page.locator(".composer-image-overlay")).toHaveCount(0);
  await capture(page, "attachment-upload-order");
  expect(await fixture(page, "draftImageNames")).toEqual(["first.png", "second.png"]);
  expect(await page.locator(".composer-image-preview img").evaluateAll(images => images.map(image => image.getAttribute("alt")))).toEqual(["first.png", "second.png"]);
});
