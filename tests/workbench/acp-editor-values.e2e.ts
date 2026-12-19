import { expect, test } from "./fixtures.ts";
import { mkdirSync } from "node:fs";
const artifacts = "temp/artifacts/acp-editor-values";
test("ACP editor preserves leading and trailing argument whitespace", async ({ page }) => {
 await page.goto("/tests/acp-editor-values.fixture.html");
 await page.getByRole("button", { name: "Save Changes" }).click();
 const saved = JSON.parse(await page.getByLabel("Saved configuration").innerText());
 mkdirSync(artifacts, { recursive: true });
 await page.screenshot({ path: `${artifacts}/${process.env.UX_BEFORE ? "arguments-before" : "arguments-after"}.png` });
 expect(saved.args).toEqual(["  preserve spaces  "]);
});
test("ACP editor preserves environment value whitespace", async ({ page }) => {
 await page.goto("/tests/acp-editor-values.fixture.html");
 await page.getByRole("button", { name: "Save Changes" }).click();
 const saved = JSON.parse(await page.getByLabel("Saved configuration").innerText());
 mkdirSync(artifacts, { recursive: true });
 await page.screenshot({ path: `${artifacts}/${process.env.UX_BEFORE ? "environment-before" : "environment-after"}.png` });
 expect(saved.env.TOKEN).toBe("  secret  ");
});
