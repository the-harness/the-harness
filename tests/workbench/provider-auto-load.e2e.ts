import { expect, test } from "./fixtures.ts";
import { mkdirSync } from "node:fs";
test("disabled catalog auto-loading does not discover when the connection changes", async ({ page }) => {
 await page.goto("/tests/provider-auto-load.fixture.html");
 await expect(page.getByRole("checkbox", { name: "Auto-load model catalog" })).not.toBeChecked();
 await page.getByRole("textbox", { name: "API base URL" }).fill("https://changed.example.com");
 await page.waitForTimeout(600);
 mkdirSync("temp/artifacts/providers-round3", { recursive: true });
 await page.screenshot({ path: `temp/artifacts/providers-round3/autoload-${process.env.UX_BEFORE ? "before" : "after"}.png` });
 await expect(page.getByLabel("Catalog requests")).toHaveText("Catalog requests: 0");
 await page.getByRole("button", { name: "Refresh models" }).click();
 await expect(page.getByLabel("Catalog requests")).toHaveText("Catalog requests: 1");
});
