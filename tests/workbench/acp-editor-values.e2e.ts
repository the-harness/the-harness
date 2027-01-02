import { expect, test } from "./component-fixtures.ts";
test("ACP editor preserves leading and trailing argument whitespace", async ({ page }) => {
 await page.goto("/tests/mount.html?entry=/tests/acp-editor-values.fixture.ts");
 await page.getByRole("button", { name: "Save Changes" }).click();
 const saved = JSON.parse(await page.getByLabel("Saved configuration").innerText());
 expect(saved.args).toEqual(["  preserve spaces  "]);
});
test("ACP editor preserves environment value whitespace", async ({ page }) => {
 await page.goto("/tests/mount.html?entry=/tests/acp-editor-values.fixture.ts");
 await page.getByRole("button", { name: "Save Changes" }).click();
 const saved = JSON.parse(await page.getByLabel("Saved configuration").innerText());
 expect(saved.env.TOKEN).toBe("  secret  ");
});
