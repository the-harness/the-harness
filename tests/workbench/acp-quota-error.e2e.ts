import { expect, test } from "./component-fixtures.ts";
test("ACP quota errors are visible in the editor after automatic and manual refresh", async ({ page }) => {
 await page.goto("/tests/mount.html?entry=/tests/acp-quota-error.fixture.ts");
 await page.getByRole("button", { name: "Configure Antigravity" }).click();
 await expect(page.getByRole("button", { name: "Refresh quota" })).toBeEnabled();
 await page.getByRole("button", { name: "Refresh quota" }).click();
 await expect(page.getByRole("button", { name: "Refresh quota" })).toBeEnabled();
 await expect(page.getByText("Quota unavailable: sign in to Antigravity and retry.", { exact: true })).toBeVisible();
});
