import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";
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
  await page.goto("/tests/history-image-retry.fixture.html");
  await expect(page.locator(".prompt-image-status")).toBeVisible();
  const evidence = process.env.HISTORY_IMAGE_RETRY_EVIDENCE;
  if (evidence) {
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: join(evidence, "failure.png") });
  }
  const retry = page.getByRole("button", { name: "Retry diagram.png", exact: true });
  await expect(retry).toBeVisible();
  available = true;
  await retry.focus();
  await page.keyboard.press("Enter");
  const preview = page.getByRole("button", { name: "Preview diagram.png", exact: true });
  await expect(preview.locator("img")).toHaveJSProperty("naturalWidth", 48);
  await expect(preview).toBeFocused();
  expect(reads).toBe(2);
  if (evidence) await page.screenshot({ path: join(evidence, "recovered.png") });
});
