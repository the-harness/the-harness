import { expect, test } from "./fixtures.ts";
import { evidence, mount, transcriptNextOptions } from "./chat-transcript-next.helpers.ts";

test.use(transcriptNextOptions);

test("a failed transcript thumbnail names the unavailable attachment", async ({ page }) => {
  await page.route("**/missing-transcript-image.png", route => route.fulfill({ status: 404, body: "missing" }));
  await mount(page, "attachment");
  await expect.poll(() => page.locator(".prompt-images img").evaluateAll(images => images.every(image => (image as HTMLImageElement).complete))).toBe(true);
  await evidence(page, "attachment-decode-failure");
  await expect(page.getByRole("status").filter({ hasText: "Could not load architecture.png" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Preview architecture.png", exact: true })).toHaveCount(0);
});
