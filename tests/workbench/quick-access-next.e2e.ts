import { expect, test } from "./component-fixtures.ts";

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/empty.html");
  await page.evaluate(() => import("/tests/quick-input-next.fixture.ts"));
});

test("a command palette lets the outside action receive its dismissing click", async ({ page }) => {
  await page.getByRole("button", { name: "Open palette", exact: true }).click();
  await expect(page.getByRole("combobox")).toBeFocused();
  await page.locator("main > button").filter({ hasText: /^Outside action$/ }).click({ force: true });
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByLabel("Outside activations")).toHaveText("1");
});

test("the command palette closes when its browser window loses focus", async ({ page }) => {
  await page.getByRole("button", { name: "Open palette", exact: true }).click();
  await expect(page.getByRole("combobox")).toBeFocused();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("Ctrl End and Ctrl Home navigate to the command palette boundaries", async ({ page }) => {
  await page.getByRole("button", { name: "Open palette", exact: true }).click();
  const input = page.getByRole("combobox");
  await input.press("Control+End");
  await expect(page.getByRole("option", { name: "Candidate 30", exact: true })).toHaveAttribute("aria-selected", "true");
  await input.press("Control+Home");
  await expect(page.getByRole("option", { name: "Candidate 01", exact: true })).toHaveAttribute("aria-selected", "true");
});
