import { expect, test } from "./component-fixtures.ts";

test("a confirmed conversation does not return as a local draft after peer removal", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/peer-session-storage.fixture.ts");
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Confirm creation", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Saved conversation", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove from peer", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome", exact: true })).toBeVisible();
});

test("restoring a peer-removed conversation loads its current history", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/peer-session-storage.fixture.ts&existing");
  await expect(page.getByText("Before peer removal", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove from peer", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Restore from peer", exact: true }).click();
  await expect(page.getByText("After peer restore", { exact: true })).toBeVisible();
  await expect(page.getByText("Before peer removal", { exact: true })).toHaveCount(0);
});
