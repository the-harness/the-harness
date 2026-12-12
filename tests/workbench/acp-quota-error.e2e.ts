import { expect, test } from "./fixtures.ts";
import { mkdirSync } from "node:fs";
test("ACP quota errors are visible in the editor after automatic and manual refresh", async ({ page }) => {
 await page.goto("/tests/acp-quota-error.fixture.html");
 await page.getByRole("button", { name: "Configure Antigravity" }).click();
 await expect(page.getByRole("button", { name: "Refresh quota" })).toBeEnabled();
 await page.getByRole("button", { name: "Refresh quota" }).click();
 await expect(page.getByRole("button", { name: "Refresh quota" })).toBeEnabled();
 mkdirSync("temp/artifacts/acp-quota-error", { recursive: true });
 await page.screenshot({ path: `temp/artifacts/acp-quota-error/${process.env.UX_BEFORE ? "before" : "after"}.png` });
 await expect(page.getByText("Quota unavailable: sign in to Antigravity and retry.", { exact: true })).toBeVisible();
});
