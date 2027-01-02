import { expect, test } from "./component-fixtures.ts";

test("navigates with arrow keys after clicking to either end of an image preview", async ({
  page,
}) => {
  await page.goto("/tests/mount.html?entry=/tests/image-lightbox-navigation.fixture.ts");
  const opener = page.getByRole("button", { name: "Preview images" });
  await opener.click();
  const lightbox = page.getByRole("dialog", { name: "Image preview" });
  const first = lightbox.getByRole("img", { name: "first.png" });
  const second = lightbox.getByRole("img", { name: "second.png" });
  const next = lightbox.getByRole("button", { name: "Next image" });
  const previous = lightbox.getByRole("button", { name: "Previous image" });
  const settleFocus = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );

  await next.click();
  await expect(second).toBeVisible();
  await expect(next).toBeDisabled();
  await settleFocus();
  await page.keyboard.press("Enter");
  await expect(second).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(first).toBeVisible();

  await page.keyboard.press("ArrowRight");
  await expect(second).toBeVisible();
  await previous.click();
  await expect(first).toBeVisible();
  await expect(previous).toBeDisabled();
  await settleFocus();
  await page.keyboard.press("ArrowRight");
  await expect(second).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(lightbox).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("image preview controls stay separate in a short window", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 132 });
  await page.goto("/tests/mount.html?entry=/tests/image-lightbox-navigation.fixture.ts");
  await page.getByRole("button", { name: "Preview images" }).click();
  const lightbox = page.getByRole("dialog", { name: "Image preview" });
  const close = lightbox.getByRole("button", { name: "Close image preview" });
  const next = lightbox.getByRole("button", { name: "Next image" });
  const closeBox = (await close.boundingBox())!;
  const nextBox = (await next.boundingBox())!;
  const overlapWidth = Math.min(closeBox.x + closeBox.width, nextBox.x + nextBox.width) - Math.max(closeBox.x, nextBox.x);
  const overlapHeight = Math.min(closeBox.y + closeBox.height, nextBox.y + nextBox.height) - Math.max(closeBox.y, nextBox.y);
  expect(Math.min(overlapWidth, overlapHeight)).toBeLessThanOrEqual(0);

  await next.click();
  await expect(lightbox.getByRole("img", { name: "second.png" })).toBeVisible();
  await close.click();
  await expect(lightbox).toHaveCount(0);
});
