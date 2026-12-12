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

test("clicking multi pick row padding toggles its checkbox", async ({ page }) => {
  await page.getByRole("button", { name: "Open multi pick", exact: true }).click();
  const row = page.getByRole("option").filter({ has: page.getByRole("checkbox", { name: "Candidate 02", exact: true }) });
  await row.click({ position: { x: 2, y: 10 } });
  await capture(page, "multi-pick-row-click");
  await expect(page.getByRole("checkbox", { name: "Candidate 02", exact: true })).toBeChecked();
});

test("multi pick checkbox arrow navigation moves keyboard focus and selection together", async ({ page }) => {
  await page.getByRole("button", { name: "Open multi pick", exact: true }).click();
  const first = page.getByRole("checkbox", { name: "Candidate 01", exact: true });
  const second = page.getByRole("checkbox", { name: "Candidate 02", exact: true });
  await first.focus();
  await first.press("ArrowDown");
  await capture(page, "multi-pick-checkbox-arrows");
  await expect(second).toBeFocused();
  await second.press("Space");
  await expect(second).toBeChecked();
  await expect(first).toBeChecked();
});

test("partial multi pick selection gives the select all checkbox a mixed state", async ({ page }) => {
  await page.getByRole("button", { name: "Open multi pick", exact: true }).click();
  await capture(page, "multi-pick-select-all-mixed");
  await expect(page.getByRole("checkbox", { name: "Toggle all checkboxes" })).toBeChecked({ indeterminate: true });
});

test("multi pick options announce their label once independently of row buttons", async ({ page }) => {
  await page.getByRole("button", { name: "Open multi pick", exact: true }).click();
  await capture(page, "multi-pick-option-name");
  await expect(page.getByRole("option").nth(1)).toHaveAccessibleName("Candidate 02");
});

test("quick pick item actions preserve typing focus in the filter", async ({ page }) => {
  await page.getByRole("button", { name: "Open multi pick", exact: true }).click();
  await page.getByRole("button", { name: "Remove candidate", exact: true }).first().click();
  await capture(page, "multi-pick-item-action-focus");
  await expect(page.getByLabel("Item actions", { exact: true })).toHaveText("1");
  await expect(page.getByRole("combobox")).toBeFocused();
  await page.keyboard.type("Candidate 02");
  await expect(page.getByRole("combobox")).toHaveValue("Candidate 02");
});

test("quick pick title actions preserve typing focus in the filter", async ({ page }) => {
  await page.getByRole("button", { name: "Open multi pick", exact: true }).click();
  await page.getByRole("button", { name: "Refresh candidates", exact: true }).click();
  await capture(page, "multi-pick-title-action-focus");
  await expect(page.getByLabel("Title actions", { exact: true })).toHaveText("1");
  await expect(page.getByRole("combobox")).toBeFocused();
});
