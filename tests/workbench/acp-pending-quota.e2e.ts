import { expect, test } from "./component-fixtures.ts";
test("ACP removal disables confirmation while deletion is pending", async ({ page }) => {
 await page.goto("/tests/mount.html?entry=/tests/acp-pending-quota.fixture.ts");
 await page.getByRole("button", { name: "Configure Antigravity" }).click();
 await page.getByRole("button", { name: "Remove Agent" }).click();
 await page.getByRole("button", { name: "Confirm Remove" }).click();
 await expect(page.getByLabel("Removal requests")).toHaveText("Removal requests: 1");
 await expect(page.getByRole("button", { name: "Confirm Remove" })).toBeDisabled();
 await expect(page.getByRole("button", { name: "Keep", exact: true })).toBeDisabled();
});
test("ACP quota fits narrow editor without horizontal overflow", async ({ page }) => {
 await page.setViewportSize({ width: 360, height: 800 });
 await page.goto("/tests/mount.html?entry=/tests/acp-pending-quota.fixture.ts");
 await page.getByRole("button", { name: "Configure Antigravity" }).click();
 await expect(page.getByText("Claude Sonnet 4.5 Thinking")).toBeAttached();
 await expect(page.getByText("Claude Sonnet 4.5 Thinking")).toBeVisible();
 const quota = page.getByRole("region", { name: "Usage quota" });
 const box = await quota.boundingBox();
 for (const bucket of await page.locator(".acp-quota-bucket").all()) {
  const bounds = await bucket.boundingBox();
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(box!.x + box!.width);
 }
});
