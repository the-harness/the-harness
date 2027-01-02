import { expect, test } from "./component-fixtures.ts";

test("image preview keeps portrait captions inside a window above the short layout threshold", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 241 });
  await page.goto("/tests/mount.html?entry=/tests/image-lightbox-edges.fixture.ts");
  await page.getByRole("button", { name: "Preview images" }).click();
  const lightbox = page.getByRole("dialog", { name: "Image preview" });
  await expect(lightbox.getByRole("status")).toHaveCount(0);
  const image = (await lightbox.getByRole("img").boundingBox())!;
  const caption = (await lightbox.locator(".lightbox-caption").boundingBox())!;

  expect(image.y).toBeGreaterThanOrEqual(0);
  expect(image.y + image.height).toBeLessThanOrEqual(caption.y);
  expect(caption.y + caption.height).toBeLessThanOrEqual(241);
});

test("image preview retains keyboard focus when a delayed thumbnail failure removes gallery controls", async ({ page }) => {
  let failImage!: () => void;
  const pendingImage = new Promise<void>((resolve) => { failImage = resolve; });
  await page.route("**/lightbox-pending.png", async (route) => {
    await pendingImage;
    await route.abort();
  });
  await page.goto("/tests/mount.html?entry=/tests/image-lightbox-edges.fixture.ts&mode=message", { waitUntil: "domcontentloaded" });
  const opener = page.getByRole("button", { name: /^Preview portrait-image/ });
  await opener.click();
  const lightbox = page.getByRole("dialog", { name: "Image preview" });
  await lightbox.getByRole("button", { name: "Next image" }).focus();
  failImage();
  await expect(lightbox.getByRole("button", { name: "Next image" })).toHaveCount(0);
  await expect(lightbox.getByRole("button", { name: "Close image preview" })).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(lightbox).toHaveCount(0);
  await expect(opener).toBeFocused();
});
