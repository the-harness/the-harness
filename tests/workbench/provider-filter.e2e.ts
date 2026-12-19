import { expect, test } from "./fixtures.ts";
import { mkdirSync } from "node:fs";
test("model search remains editable after removing the ninth model", async ({ page }) => {
 await page.goto("/tests/provider-filter.fixture.html");
 await page.getByRole("searchbox", { name: "Search models" }).fill("Model 8");
 await page.getByRole("button", { name: "Remove Model 8", exact: true }).click();
 mkdirSync("temp/artifacts/provider-filter", { recursive: true });
 await page.screenshot({ path: `temp/artifacts/provider-filter/${process.env.UX_BEFORE ? "before" : "after"}.png` });
 await expect(page.getByRole("searchbox", { name: "Search models" })).toBeVisible();
 await page.getByRole("searchbox", { name: "Search models" }).fill("");
 await expect(page.locator(".model-row")).toHaveCount(8);
});
