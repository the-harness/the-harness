import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

test.beforeEach(async ({ page }) => {
  await page.route("**/quick-input-next", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/quick-input-next");
  await page.evaluate(() => import("/tests/quick-input-next.fixture.ts"));
});

async function capture(page: Page, id: string) {
  if (!process.env.QUICK_INPUT_CAPTURE) return;
  mkdirSync(process.env.QUICK_INPUT_CAPTURE, { recursive: true });
  await page.screenshot({ path: `${process.env.QUICK_INPUT_CAPTURE}/${id}.png` });
}

test("a command palette lets the outside action receive its dismissing click", async ({ page }) => {
  await page.getByRole("button", { name: "Open palette", exact: true }).click();
  await expect(page.getByRole("combobox")).toBeFocused();
  await page.locator("main > button").filter({ hasText: /^Outside action$/ }).click({ force: true });
  await capture(page, "palette-outside-click");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByLabel("Outside activations")).toHaveText("1");
});

test("the command palette closes when its browser window loses focus", async ({ page }) => {
  await page.getByRole("button", { name: "Open palette", exact: true }).click();
  await expect(page.getByRole("combobox")).toBeFocused();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await capture(page, "palette-window-blur");
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("Ctrl End and Ctrl Home navigate to the command palette boundaries", async ({ page }) => {
  await page.getByRole("button", { name: "Open palette", exact: true }).click();
  const input = page.getByRole("combobox");
  await input.press("Control+End");
  await capture(page, "palette-boundary-navigation");
  await expect(page.getByRole("option", { name: "Candidate 30", exact: true })).toHaveAttribute("aria-selected", "true");
  await input.press("Control+Home");
  await expect(page.getByRole("option", { name: "Candidate 01", exact: true })).toHaveAttribute("aria-selected", "true");
});
