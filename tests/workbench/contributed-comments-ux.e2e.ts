import { expect, test } from "./component-fixtures.ts";

test("reply labels target their own session when thread handles collide", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/contributed-comments-ux.fixture.ts");
  const threads = page.locator(".comment-thread");
  await threads.nth(1).locator("label").click();
  await expect(threads.nth(1).locator("textarea")).toBeFocused();
});

test("submitting a comment preserves text typed while the request is pending", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/contributed-comments-ux.fixture.ts");
  const thread = page.locator(".comment-thread").first();
  await thread.locator("textarea").fill("First reply");
  await thread.getByRole("button", { name: "Send reply" }).click();
  await thread.locator("textarea").fill("Next reply draft");
  await page.waitForTimeout(1900);
  await expect(thread.locator("textarea")).toHaveValue("Next reply draft");
});

test("pending comment submission disables another send", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/contributed-comments-ux.fixture.ts");
  const thread = page.locator(".comment-thread").first();
  await thread.locator("textarea").fill("Please review this change");
  const send = thread.getByRole("button", { name: "Send reply" });
  await send.click();
  expect(await send.isDisabled()).toBe(true);
});

test("comment threads render filenames containing literal percent signs", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/contributed-comments-ux.fixture.ts&percent");
  await page.waitForTimeout(800);
  await expect(page.locator(".thread-title").first()).toHaveText("100% ready.ts");
});
