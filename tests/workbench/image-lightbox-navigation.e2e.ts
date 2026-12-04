import { expect, test } from "./fixtures.ts";

test("navigates with arrow keys after clicking to either end of an image preview", async ({
  page,
}) => {
  await page.goto("/tests/image-lightbox-navigation.fixture.html");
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
