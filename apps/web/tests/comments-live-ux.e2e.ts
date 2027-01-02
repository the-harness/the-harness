import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "../../../tests/workbench/component-fixtures.ts";

async function capture(page: Page, name: string) {
  const directory = resolve("temp/artifacts/comments-live-ux");
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}-${process.env.UX_EVIDENCE_PHASE ?? "after"}.png` });
}
async function open(page: Page, scenario: string) {
  await page.goto(`/tests/mount.html?entry=/tests/comments-live-ux.fixture.ts&scenario=${scenario}`);
  await expect(page.locator("#app[data-v-app]")).toBeVisible();
}
async function recycle(page: Page) {
  await page.evaluate(async () => (await import("/tests/comments-live-ux.fixture.ts")).removeThread());
  await expect(page.getByText("No comments", { exact: true })).toBeVisible();
  await page.evaluate(async () => (await import("/tests/comments-live-ux.fixture.ts")).recreateThread());
  await expect(page.locator("textarea")).toBeVisible();
}

test("comment reply failures remain visible while the user focuses the draft", async ({ page }) => {
  await open(page, "error");
  await page.locator("textarea").fill("Please review this change");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("alert")).toContainText("Your reply was not sent");
  await page.locator("textarea").focus();
  await capture(page, "reply-error-focus");
  await expect(page.getByRole("alert")).toContainText("Your reply was not sent", { timeout: 2000 });
});

test("replacement comment threads do not inherit a pending reply lock or completion", async ({ page }) => {
  await open(page, "pending");
  await page.locator("textarea").fill("Please review this change");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("button", { name: "Send reply" })).toBeDisabled();
  await recycle(page);
  await page.locator("textarea").fill("Please review this change");
  const locked = await page.getByRole("button", { name: "Send reply" }).isDisabled();
  await page.evaluate(async () => (await import("/tests/comments-live-ux.fixture.ts")).finishReply());
  await capture(page, "replacement-reply-draft");
  expect(locked).toBe(false);
  await expect(page.locator("textarea")).toHaveValue("Please review this change");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.locator("output")).toHaveText("Submitted replies: 2");
  await page.evaluate(async () => (await import("/tests/comments-live-ux.fixture.ts")).finishReply());
  await expect(page.locator("textarea")).toHaveValue("");
});

test("replacement comment threads ignore errors from a removed thread reply", async ({ page }) => {
  await open(page, "pending");
  await page.locator("textarea").fill("Old reply");
  await page.getByRole("button", { name: "Send reply" }).click();
  await recycle(page);
  await page.locator("textarea").fill("Reply for the new review");
  await page.evaluate(async () => (await import("/tests/comments-live-ux.fixture.ts")).finishReply(true));
  await capture(page, "replacement-reply-error");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator("textarea")).toHaveValue("Reply for the new review");
});

test("replacing the comments owner isolates old reply completion from the new draft", async ({ page }) => {
  await open(page, "pending");
  await page.locator("textarea").fill("Please review this change");
  await page.getByRole("button", { name: "Send reply" }).click();
  await page.evaluate(async () => (await import("/tests/comments-live-ux.fixture.ts")).replaceOwner());
  await page.locator("textarea").fill("Please review this change");
  await expect(page.getByRole("button", { name: "Send reply" })).toBeEnabled();
  await page.evaluate(async () => (await import("/tests/comments-live-ux.fixture.ts")).finishReply());
  await expect(page.locator("textarea")).toHaveValue("Please review this change");
});

test("ordinary comment refresh retains the pending lock and a newly edited draft", async ({ page }) => {
  await open(page, "pending");
  await page.locator("textarea").fill("First reply");
  await page.getByRole("button", { name: "Send reply" }).click();
  await page.evaluate(async () => (await import("/tests/comments-live-ux.fixture.ts")).refreshThread());
  await page.locator("textarea").fill("Next reply draft");
  await expect(page.getByRole("button", { name: "Send reply" })).toBeDisabled();
  await page.evaluate(async () => (await import("/tests/comments-live-ux.fixture.ts")).finishReply());
  await expect(page.getByRole("button", { name: "Send reply" })).toBeEnabled();
  await expect(page.locator("textarea")).toHaveValue("Next reply draft");
});
