import { expect, test } from "./component-fixtures.ts";
import { image } from "./composer-next-helpers.ts";

test("a historical user image retries a temporary URL load failure without losing keyboard focus", async ({ page }) => {
  let available = false;
  let reads = 0;
  await page.route("**/history-image.png", route => {
    reads++;
    return route.fulfill({
      status: available ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
      contentType: available ? "image/png" : "text/plain",
      body: available ? image("first.png").buffer : "Temporarily unavailable",
    });
  });
  await page.goto("/tests/mount.html?entry=/tests/history-image-retry.fixture.ts");
  await expect(page.locator(".prompt-image-status")).toBeVisible();
  const retry = page.getByRole("button", { name: "Retry diagram.png", exact: true });
  await expect(retry).toBeVisible();
  available = true;
  await retry.focus();
  await page.keyboard.press("Enter");
  const preview = page.getByRole("button", { name: "Preview diagram.png", exact: true });
  await expect(preview.locator("img")).toHaveJSProperty("naturalWidth", 48);
  await expect(preview).toBeFocused();
  expect(reads).toBe(2);
});
