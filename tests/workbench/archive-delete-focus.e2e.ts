import { expect, test } from "./component-fixtures.ts";

test.setTimeout(90_000);

test("permanently deleting the focused archived conversation recovers filter focus", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/session-audit.fixture.ts&archive");
  await page.getByRole("button", { name: "Delete permanently", exact: true }).press("Enter");
  await expect(page.getByText("No archived conversations.", { exact: true })).toBeVisible();
  await expect(page.getByRole("searchbox")).toBeFocused();
});
