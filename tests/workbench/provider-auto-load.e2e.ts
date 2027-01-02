import { expect, test } from "./component-fixtures.ts";
test("disabled catalog auto-loading does not discover when the connection changes", async ({ page }) => {
 await page.goto("/tests/mount.html?entry=/tests/provider-auto-load.fixture.ts");
 await expect(page.getByRole("checkbox", { name: "Auto-load model catalog" })).not.toBeChecked();
 await page.getByRole("textbox", { name: "API base URL" }).fill("https://changed.example.com");
 await page.waitForTimeout(600);
 await expect(page.getByLabel("Catalog requests")).toHaveText("Catalog requests: 0");
 await page.getByRole("button", { name: "Refresh models" }).click();
 await expect(page.getByLabel("Catalog requests")).toHaveText("Catalog requests: 1");
});
