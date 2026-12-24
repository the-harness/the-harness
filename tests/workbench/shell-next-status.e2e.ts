import { mkdirSync } from "node:fs";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const out = process.env.SHELL_NEXT_OUT ?? new URL("../../temp/artifacts/web-ux-next/shell/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const stage = process.env.SHELL_NEXT_STAGE ?? "after";
const fixture = "/tests/shell-next-status.fixture.ts";
const shot = (page: Page, name: string) => page.screenshot({ path: `${out}/${name}-${stage}.png`, animations: "disabled" });
const call = (page: Page, method: string, arg?: number | string) => page.evaluate(async ({ fixture, method, arg }) => (await import(fixture))[method](arg), { fixture, method, arg });
async function start(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await call(page, "prepare");
}
test.setTimeout(120_000);

test("right status priorities run inward from the right edge", async ({ page }) => {
  await start(page);
  await call(page, "addStatuses");
  await shot(page, "status-right-priority");
  const high = (await page.getByRole("button", { name: "High priority", exact: true }).boundingBox())!;
  const low = (await page.getByRole("button", { name: "Low priority", exact: true }).boundingBox())!;
  expect(high.x).toBeGreaterThan(low.x);
});

test("Escape leaves a status entry and returns to editor content", async ({ page }) => {
  await start(page);
  await call(page, "addStatuses");
  await page.getByRole("button", { name: "High priority", exact: true }).focus();
  await page.keyboard.press("Escape");
  await shot(page, "status-escape");
  await expect(page.locator("footer.statusbar")).toBeFocused();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => !!document.activeElement?.closest(".editor-part"))).toBe(true);
});
