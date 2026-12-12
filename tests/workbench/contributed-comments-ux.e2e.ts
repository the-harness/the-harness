import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

async function capture(page: import("@playwright/test").Page, issue: string) {
  const directory = resolve("temp/artifacts/contributed-comments-ux");
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${issue}-${process.env.UX_EVIDENCE_PHASE ?? "after"}.png` });
}

test("reply labels target their own session when thread handles collide", async ({ page }) => {
  await page.goto("/tests/contributed-comments-ux.fixture.html");
  const threads = page.locator(".comment-thread");
  await threads.nth(1).locator("label").click();
  await capture(page, "reply-label");
  await expect(threads.nth(1).locator("textarea")).toBeFocused();
});

test("submitting a comment preserves text typed while the request is pending", async ({ page }) => {
  await page.goto("/tests/contributed-comments-ux.fixture.html");
  const thread = page.locator(".comment-thread").first();
  await thread.locator("textarea").fill("First reply");
  await thread.getByRole("button", { name: "Send reply" }).click();
  await thread.locator("textarea").fill("Next reply draft");
  await page.waitForTimeout(1900);
  await capture(page, "pending-draft");
  await expect(thread.locator("textarea")).toHaveValue("Next reply draft");
});

test("pending comment submission disables another send", async ({ page }) => {
  await page.goto("/tests/contributed-comments-ux.fixture.html");
  const thread = page.locator(".comment-thread").first();
  await thread.locator("textarea").fill("Please review this change");
  const send = thread.getByRole("button", { name: "Send reply" });
  await send.click();
  await capture(page, "duplicate-reply");
  expect(await send.isDisabled()).toBe(true);
});

test("comment threads render filenames containing literal percent signs", async ({ page }) => {
  await page.goto("/tests/contributed-comments-ux.fixture.html?percent");
  await page.waitForTimeout(800);
  await capture(page, "percent-filename");
  await expect(page.locator(".thread-title").first()).toHaveText("100% ready.ts");
});
