import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

for (const failure of ["failed", "missing"] as const) {
  test(`saved draft images recover in place after a ${failure} storage read`, async ({ page }) => {
    await page.goto("/tests/draft-image-retry.fixture.html");
    await expect(page.locator("#app[data-v-app]")).toBeVisible();
    await page.evaluate(async failure => {
      (await import("/tests/draft-image-retry.fixture.ts")).savedImage(failure);
    }, failure);
    await expect(page.locator(".attachment-status")).toContainText("A saved image is unavailable");
    await expect.poll(() => page.evaluate(async () => {
      return (await import("/tests/draft-image-retry.fixture.ts")).readCount();
    })).toBe(1);
    const evidence = process.env.DRAFT_IMAGE_RETRY_EVIDENCE;
    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      await page.screenshot({ path: join(evidence, `${failure}.png`) });
    }
    await page.evaluate(async () => {
      (await import("/tests/draft-image-retry.fixture.ts")).allowReads();
    });
    const retry = page.getByRole("button", { name: "Retry loading diagram.png", exact: true });
    await expect(retry).toBeVisible();
    await retry.focus();
    await page.keyboard.press("Enter");
    const preview = page.locator(".composer-image-preview");
    await expect(preview.locator("img")).toHaveJSProperty("naturalWidth", 48);
    await expect(preview).toBeFocused();
    await expect(page.getByRole("textbox", { name: "Message Harness" })).toHaveValue("Keep this draft while the image recovers");
    await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeEnabled();
    await expect.poll(() => page.evaluate(async () => {
      return (await import("/tests/draft-image-retry.fixture.ts")).readCount();
    })).toBe(2);
  });
}
