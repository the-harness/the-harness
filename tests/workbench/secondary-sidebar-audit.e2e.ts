import { mkdirSync } from "node:fs";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const fixture = "/tests/secondary-sidebar-audit.fixture.ts";
const output = process.env.SECONDARY_SIDEBAR_OUT ??
  new URL("../../temp/artifacts/secondary-sidebar-audit/", import.meta.url).pathname;
const stage = process.env.SECONDARY_SIDEBAR_STAGE ?? "after";
mkdirSync(output, { recursive: true });
test.setTimeout(120_000);

async function call(page: Page, method: string) {
  await page.evaluate(async ({ fixture, method }) => (await import(fixture))[method](), { fixture, method });
}
async function start(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await expect(page.getByRole("heading", { name: "Welcome to Harness", exact: true })).toBeVisible();
  await call(page, "install");
  await page.evaluate(() => document.fonts.ready);
}

for (const width of [1440, 375]) {
  test(`secondary view action updates preserve the editing caret at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await start(page);
    const title = page.getByRole("textbox", { name: "Note title", exact: true });
    await title.fill("Release notes");
    await title.evaluate((input: HTMLInputElement) => input.setSelectionRange(4, 4));
    await call(page, "updateActions");
    await expect(page.getByRole("button", { name: "Save notes", exact: true })).toBeVisible();
    await page.locator('[data-workbench-part="right"]').screenshot({ path: `${output}/action-update-${width}-${stage}.png`, animations: "disabled" });
    await expect(title).toBeFocused();
    expect(await title.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(4);
    await page.keyboard.type("X");
    await expect(title).toHaveValue("ReleXase notes");
  });
}

test("replacing secondary view content still recovers focus into the new content", async ({ page }) => {
  await start(page);
  await page.getByRole("textbox", { name: "Note title", exact: true }).focus();
  await call(page, "replaceContent");
  await expect(page.getByRole("textbox", { name: "Replacement note title", exact: true })).toBeFocused();
});
