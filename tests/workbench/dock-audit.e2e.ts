import { mkdirSync } from "node:fs";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const out = new URL("../../temp/artifacts/dock-audit/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const stage = process.env.DOCK_AUDIT_STAGE ?? "after";
const fixture = "/tests/dock-audit.fixture.ts";
test.setTimeout(120_000);
async function setup(page: Page, location?: "within") {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async ({ fixture, location }) => (await import(fixture)).install(location), { fixture, location });
}
const open = (page: Page, name: string) => page.evaluate(async ({ fixture, name }) => (await import(fixture)).open(name), { fixture, name });
const shot = (page: Page, name: string) => page.screenshot({ path: `${out}${name}-${stage}.png` });

test("closing and reopening a middle editor keeps its position", async ({ page }) => {
  await setup(page);
  for (const name of ["Alpha", "Bravo", "Charlie"]) await open(page, name);
  await page.getByRole("button", { name: "Close Bravo", exact: true }).click();
  await open(page, "Bravo");
  await shot(page, "reopen-position");
  await expect(page.locator(".dv-tab .workbench-tab-title")).toHaveText(["Welcome", "Alpha", "Bravo", "Charlie"]);
});

test("a moved within renderer reopens in its chosen group", async ({ page }) => {
  await setup(page, "within");
  await open(page, "Alpha");
  await page.evaluate(async (fixture) => (await import(fixture)).move("Alpha"), fixture);
  await open(page, "Bravo");
  await page.evaluate(async (fixture) => (await import(fixture)).move("Bravo", "Alpha"), fixture);
  await page.getByRole("button", { name: "Close Alpha", exact: true }).click();
  await open(page, "Alpha");
  await shot(page, "reopen-group");
  const state = await page.evaluate(async (fixture) => (await import(fixture)).state(), fixture);
  expect(state.find((group: { titles: string[] }) => group.titles.includes("Alpha"))?.titles).toEqual(["Alpha", "Bravo"]);
});

test("bottom panel tabs expose their associated tabpanel", async ({ page }) => {
  await setup(page);
  await page.evaluate(async (fixture) => (await import(fixture)).panels(), fixture);
  const selected = page.getByRole("tab", { name: "Audit panel 1", exact: true });
  await shot(page, "panel-relationship");
  const controls = await selected.getAttribute("aria-controls");
  expect(controls).toBeTruthy();
  await expect(page.locator(`[id="${controls}"]`)).toHaveAttribute("role", "tabpanel");
  await expect(page.locator(`[id="${controls}"]`)).toHaveAttribute("aria-labelledby", (await selected.getAttribute("id"))!);
});

test("bottom panel tab entry follows the externally selected panel", async ({ page }) => {
  await setup(page);
  await page.evaluate(async (fixture) => (await import(fixture)).panels(), fixture);
  const first = page.getByRole("tab", { name: "Audit panel 1", exact: true });
  await first.focus();
  await page.getByRole("button", { name: "Toggle bottom panel", exact: true }).focus();
  await page.evaluate(async (fixture) => (await import(fixture)).selectPanel(2), fixture);
  await page.getByRole("textbox", { name: "Panel 3 content", exact: true }).focus();
  await page.keyboard.press("Shift+Tab");
  await shot(page, "panel-tab-entry");
  await expect(page.getByRole("tab", { name: "Audit panel 3", exact: true })).toBeFocused();
});
