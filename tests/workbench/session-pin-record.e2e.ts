import { expect, test } from "./component-fixtures.ts";

test("the conversation navigator renders and unpins the real synchronized record", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/mount.html?entry=/tests/session-pin-record.fixture.ts");
  const list = page.getByRole("list", { name: "Pinned conversations" });
  await expect(list.getByRole("button", { name: "Pinned conversation", exact: true })).toBeVisible();
  await list.getByRole("button", { name: "Unpin conversation", exact: true }).click();
  await expect(list).toHaveCount(0);
  await expect(page.getByRole("treeitem", { name: /^Pinned conversation,/ })).toBeVisible();
  expect(errors).toEqual([]);
});
