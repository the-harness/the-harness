import { expect, test } from "./component-fixtures.ts";
test("model search remains editable after removing the ninth model", async ({ page }) => {
 await page.goto("/tests/mount.html?entry=/tests/provider-filter.fixture.ts");
 await page.getByRole("searchbox", { name: "Search models" }).fill("Model 8");
 await page.getByRole("button", { name: "Remove Model 8", exact: true }).click();
 await expect(page.getByRole("searchbox", { name: "Search models" })).toBeVisible();
 await page.getByRole("searchbox", { name: "Search models" }).fill("");
 await expect(page.locator(".model-row")).toHaveCount(8);
});
