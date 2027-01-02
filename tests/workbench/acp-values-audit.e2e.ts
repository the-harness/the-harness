import { expect, test } from "./integration-audit.fixture.ts";

test("ACP rejects duplicate environment variable keys", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/integrations-audit.fixture.ts");
  await page.getByLabel("Environment variables", { exact: false }).fill("TOKEN=first\nTOKEN=second");
  await page.getByRole("button", { name: "Save Changes" }).click();
  await expect(page.getByText('Duplicate environment variable "TOKEN".', { exact: true })).toBeVisible();
  await expect(page.getByLabel("Saved configuration")).toHaveText("No submission");
});

test("ACP preserves empty arguments when editing another field", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/integrations-audit.fixture.ts");
  await page.getByLabel("Name", { exact: true }).fill("Renamed agent");
  await page.getByRole("button", { name: "Save Changes" }).click();
  expect(JSON.parse(await page.getByLabel("Saved configuration").innerText()).args).toEqual(["--flag", "", "tail"]);
});