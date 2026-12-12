import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("the conversation navigator renders and unpins the real synchronized record", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/session-pin-record.fixture.html");
  const list = page.getByRole("list", { name: "Pinned conversations" });
  await expect(list.getByRole("button", { name: "Pinned conversation", exact: true })).toBeVisible();
  const directory = process.env.HARNESS_PIN_EVIDENCE;
  if (directory) {
    await page.evaluate(() => document.fonts.ready);
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: join(directory, "pin-record-after.png"), animations: "disabled" });
  }
  await list.getByRole("button", { name: "Unpin conversation", exact: true }).click();
  await expect(list).toHaveCount(0);
  await expect(page.getByRole("treeitem", { name: /^Pinned conversation,/ })).toBeVisible();
  expect(errors).toEqual([]);
});
