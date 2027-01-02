import { expect, test, type Page } from "./component-fixtures.ts";

async function mount(page: Page) {
  await page.goto("/tests/empty.html");
  await page.evaluate(async () => (await import("/tests/response-copy-view-owner.fixture.ts")).mountResponseCopy());
  await expect(page.getByRole("button", { name: "Copy response", exact: true })).toBeVisible();
}

const setResponse = (page: Page, text: string | null) => page.evaluate(async text =>
  (await import("/tests/response-copy-view-owner.fixture.ts")).setResponse(text), text);
const finishWrite = (page: Page, index: number, reject = false) => page.evaluate(async ({ index, reject }) =>
  (await import("/tests/response-copy-view-owner.fixture.ts")).finishWrite(index, reject), { index, reject });

test("delayed clipboard success does not confirm a replacement response", async ({ page }) => {
  await mount(page);
  await page.getByRole("button", { name: "Copy response", exact: true }).click();
  await setResponse(page, "Updated response");
  await expect(page.getByText("Updated response", { exact: true })).toBeVisible();
  expect(await finishWrite(page, 0)).toBe("Original response");
  expect(await page.getByRole("button", { name: "Response copied", exact: true }).count()).toBe(0);
});

test("only the latest copy request owns the response confirmation", async ({ page }) => {
  await mount(page);
  const copy = page.getByRole("button", { name: "Copy response", exact: true });
  await copy.click();
  await copy.click();
  await finishWrite(page, 0);
  expect(await page.getByRole("button", { name: "Response copied", exact: true }).count()).toBe(0);
  await finishWrite(page, 1);
  await expect(page.getByRole("button", { name: "Response copied", exact: true })).toBeVisible();
});

test("clipboard failures for removed responses do not create stale notifications", async ({ page }) => {
  await mount(page);
  await page.getByRole("button", { name: "Copy response", exact: true }).click();
  await setResponse(page, null);
  await finishWrite(page, 0, true);
  await expect(page.getByText("Clipboard is not available in this browser", { exact: true })).toHaveCount(0);
});

test("changing response text clears completed copy confirmation immediately", async ({ page }) => {
  await mount(page);
  await page.getByRole("button", { name: "Copy response", exact: true }).click();
  await finishWrite(page, 0);
  await expect(page.getByRole("button", { name: "Response copied", exact: true })).toBeVisible();
  await setResponse(page, "Updated response");
  await expect(page.getByRole("button", { name: "Copy response", exact: true })).toBeVisible({ timeout: 500 });
});
