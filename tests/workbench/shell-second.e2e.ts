import { mkdirSync } from "node:fs";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const stage = process.env.SHELL_SECOND_STAGE ?? "after";
const output = new URL("../../temp/artifacts/shell-second/", import.meta.url).pathname;
mkdirSync(output, { recursive: true });
const fixture = "/tests/shell-second.fixture.ts";
function call(page: Page, method: string, argument?: unknown) {
  return page.evaluate(async ({ fixture, method, argument }) => (await import(fixture))[method](argument),
    { fixture, method, argument });
}
async function start(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await expect(page.getByRole("heading", { name: "Welcome to Harness", exact: true })).toBeVisible();
}
function screenshot(page: Page, name: string) {
  return page.screenshot({ path: `${output}/${name}-${stage}.png`, animations: "disabled" });
}

test("contributed status labels retain mixed icon meanings in their accessible name", async ({ page }) => {
  await start(page);
  await call(page, "addStatus", { id: "diagnostics", text: "$(error) 3 $(warning) 4", command: "diagnostics" });
  const item = page.locator("footer .statusbar-item").filter({ hasText: "3" });
  await item.focus();
  await screenshot(page, "mixed-icons");
  await expect(item).toHaveAccessibleName(/error\s+3\s+warning\s+4/);
});

test("failed status commands show recoverable error feedback", async ({ page }) => {
  await start(page);
  await call(page, "addStatus", { id: "failure", text: "Run status action", command: "status-failure", fails: true });
  await page.getByRole("button", { name: "Run status action", exact: true }).click();
  await screenshot(page, "command-error");
  await expect(page.getByText("Status action could not finish", { exact: true })).toBeVisible();
});

test("priority changes preserve focus on the same contributed status", async ({ page }) => {
  await start(page);
  await call(page, "addStatus", { id: "first", text: "First status", command: "first", priority: 20 });
  await call(page, "addStatus", { id: "focused", text: "Focused status", command: "focused", priority: 10 });
  const item = page.getByRole("button", { name: "Focused status", exact: true });
  await item.focus();
  await call(page, "updateStatus", { id: "focused", priority: 30 });
  await screenshot(page, "priority-focus");
  await expect(item).toBeFocused();
});

test("alignment changes preserve focus on the same contributed status", async ({ page }) => {
  await start(page);
  await call(page, "addStatus", { id: "moving", text: "Moving status", command: "moving", alignment: "left" });
  const item = page.getByRole("button", { name: "Moving status", exact: true });
  await item.focus();
  await call(page, "updateStatus", { id: "moving", alignment: "right" });
  await screenshot(page, "alignment-focus");
  await expect(item).toBeFocused();
});

test("status keyboard navigation includes native links contributed through slots", async ({ page }) => {
  await start(page);
  await call(page, "addStatus", { id: "before-link", text: "Before link", command: "before-link" });
  await call(page, "addLinkStatus");
  await page.getByRole("button", { name: "Before link", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await screenshot(page, "status-link-focus");
  await expect(page.getByRole("link", { name: "Status help", exact: true })).toBeFocused();
});

test.describe("touch status details", () => {
  test.use({ hasTouch: true });
  test("passive status details can be opened with a tap", async ({ page }) => {
    await start(page);
    await call(page, "addStatus", { id: "touch-passive", text: "Build details", tooltip: "Last build completed successfully" });
    await page.getByText("Build details", { exact: true }).tap();
    await screenshot(page, "passive-touch");
    await expect(page.getByRole("tooltip")).toContainText("Last build completed successfully");
  });
});
