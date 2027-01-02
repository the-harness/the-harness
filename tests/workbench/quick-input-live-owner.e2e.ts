import { expect, test, type Locator, type Page } from "./component-fixtures.ts";

async function mount(page: Page, multiple = false) {
  await page.goto("/tests/empty.html");
  await page.evaluate(async multiple => (await import("/tests/quick-input-live-owner.fixture.ts")).mount(multiple), multiple);
}

async function pressWithoutRelease(page: Page, target: Locator) {
  const bounds = (await target.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
}

async function result(page: Page) {
  return page.evaluate(async () => (await import("/tests/quick-input-live-owner.fixture.ts")).result());
}

test("replacing live picker rows during a pointer gesture does not accept the replacement", async ({ page }) => {
  await mount(page);
  await pressWithoutRelease(page, page.getByRole("option", { name: "Staging", exact: true }));
  await page.evaluate(async () => (await import("/tests/quick-input-live-owner.fixture.ts")).replaceRows());
  await expect(page.getByRole("option", { name: "Production", exact: true })).toBeVisible();
  await page.mouse.up();
  expect(await result(page)).toMatchObject({ accepted: "None" });
  await page.getByRole("option", { name: "Production", exact: true }).click();
  expect(await result(page)).toMatchObject({ accepted: "Production" });
});

test("reordering live multi pick rows retains focus on the same choice", async ({ page }) => {
  await mount(page, true);
  const staging = page.getByRole("checkbox", { name: "Staging", exact: true });
  await staging.focus();
  await page.evaluate(async () => (await import("/tests/quick-input-live-owner.fixture.ts")).reverseRows());
  await expect(staging).toBeFocused();
  await page.keyboard.press("Space");
  expect(await result(page)).toMatchObject({ selected: ["Staging"] });
});

test("replacing a live picker title button during a pointer gesture does not invoke its replacement", async ({ page }) => {
  await mount(page);
  await pressWithoutRelease(page, page.getByRole("button", { name: "Stage action", exact: true }).first());
  await page.evaluate(async () => (await import("/tests/quick-input-live-owner.fixture.ts")).replaceHeaderButton());
  await expect(page.getByRole("button", { name: "Production action", exact: true }).first()).toBeVisible();
  await page.mouse.up();
  expect(await result(page)).toMatchObject({ action: "None" });
});

test("replacing a live item action during a pointer gesture does not invoke its replacement", async ({ page }) => {
  await mount(page);
  const staging = page.getByRole("option", { name: "Staging", exact: true });
  await pressWithoutRelease(page, staging.getByRole("button", { name: "Stage action", exact: true }));
  await page.evaluate(async () => (await import("/tests/quick-input-live-owner.fixture.ts")).replaceItemButton());
  await expect(staging.getByRole("button", { name: "Production action", exact: true })).toBeVisible();
  await page.mouse.up();
  expect(await result(page)).toMatchObject({ action: "None" });
});

test("replacing a live text input action during a pointer gesture does not invoke its replacement", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/quick-input-live-owner.fixture.ts")).showTextInput());
  await pressWithoutRelease(page, page.getByRole("button", { name: "Stage action", exact: true }));
  await page.evaluate(async () => (await import("/tests/quick-input-live-owner.fixture.ts")).replaceTextAction());
  await expect(page.getByRole("button", { name: "Production action", exact: true })).toBeVisible();
  await page.mouse.up();
  expect(await result(page)).toMatchObject({ action: "None" });
});

test("removing the focused live picker choice returns focus to the filter", async ({ page }) => {
  await mount(page, true);
  await page.getByRole("checkbox", { name: "Staging", exact: true }).focus();
  await page.evaluate(async () => (await import("/tests/quick-input-live-owner.fixture.ts")).replaceRows());
  await expect(page.getByRole("combobox")).toBeFocused();
});

test("replacing a focused live picker title action returns focus to the filter", async ({ page }) => {
  await mount(page);
  await page.getByRole("button", { name: "Stage action", exact: true }).first().focus();
  await page.evaluate(async () => (await import("/tests/quick-input-live-owner.fixture.ts")).replaceHeaderButton());
  await expect(page.getByRole("combobox")).toBeFocused();
});

test("a live update from an active-item callback keeps keyboard focus with the activated choice", async ({ page }) => {
  await mount(page, true);
  await page.getByRole("checkbox", { name: "Staging", exact: true }).focus();
  await page.evaluate(async () => (await import("/tests/quick-input-live-owner.fixture.ts")).reverseOnNextActivation());
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("checkbox", { name: "Production", exact: true })).toBeFocused();
});

test("a replacement live picker cannot inherit a pressed title button even when it reuses the button object", async ({ page }) => {
  await mount(page);
  await pressWithoutRelease(page, page.getByRole("button", { name: "Stage action", exact: true }).first());
  await page.evaluate(async () => (await import("/tests/quick-input-live-owner.fixture.ts")).replacePicker());
  await expect(page.getByRole("dialog", { name: "Replacement choices", exact: true })).toBeVisible();
  await page.mouse.up();
  expect(await result(page)).toMatchObject({ action: "None" });
});

test("removing the focused final live picker choice returns focus to the filter", async ({ page }) => {
  await mount(page, true);
  await page.getByRole("checkbox", { name: "Production", exact: true }).focus();
  await page.evaluate(async () => (await import("/tests/quick-input-live-owner.fixture.ts")).removeLastRow());
  await expect(page.getByRole("combobox")).toBeFocused();
});
