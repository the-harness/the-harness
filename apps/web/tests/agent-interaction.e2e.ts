import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "../../../tests/workbench/component-fixtures.ts";

function openFixture(page: Page, scenario: string) {
  return page.goto(`/tests/mount.html?entry=/tests/agent-interaction.fixture.ts&case=${scenario}`);
}

async function capture(page: Page, name: string) {
  const directory = process.env.HARNESS_UX_EVIDENCE;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${name}.png`), animations: "disabled" });
}

test.use({ viewport: { width: 420, height: 430 } });

test("Ask User restores keyboard focus after a failed answer", async ({ page }) => {
  await openFixture(page, "retry");
  await page.getByRole("textbox", { name: "Deployment phrase" }).fill("Sample answer");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const submit = page.getByRole("button", { name: "Submit answer" });
  await expect(submit).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Couldn’t send your response. Try again.")).toBeVisible();
  await capture(page, "answer-retry-focus");
  await expect(submit).toBeFocused({ timeout: 2000 });
});

test("Ask User preserves leading and trailing spaces in secret answers", async ({ page }) => {
  await openFixture(page, "secret");
  await page.getByLabel("Deployment phrase").fill(" demo ");
  await page.getByRole("button", { name: "Submit answer" }).click();
  await expect(page.getByText(/Submitted characters: /)).toBeVisible();
  await capture(page, "secret-answer-spaces");
  await expect(page.getByText("Submitted characters: 6")).toBeVisible({ timeout: 2000 });
});

test("the active goal control shows and announces the Pause action", async ({ page }) => {
  await openFixture(page, "goal-action");
  const goal = page.locator(".kgb-pill");
  await expect(goal).toBeVisible();
  await capture(page, "goal-pause-icon");
  await expect(goal).toHaveAccessibleName(/pause goal/i, { timeout: 2000 });
  await expect(goal.locator(".i-codicon-debug-pause")).toBeVisible();
});

test("pressing the goal control twice during a pending request sends only one request", async ({ page }) => {
  await openFixture(page, "goal-pending");
  const goal = page.locator(".kgb-pill");
  await goal.click();
  await goal.click({ force: true });
  await capture(page, "goal-pending");
  await expect(page.getByText("Pause requests: 1")).toBeVisible({ timeout: 2000 });
  await expect(goal).toBeDisabled();
});

test("a failed goal pause shows an error and allows retrying", async ({ page }) => {
  await openFixture(page, "goal-failure");
  const goal = page.locator(".kgb-pill");
  await goal.click();
  await page.getByRole("button", { name: "Interrupt request" }).click();
  await new Promise((resolve) => setTimeout(resolve, 100));
  await capture(page, "goal-failure");
  await expect(page.getByText("Couldn’t pause the goal. Try again.")).toBeVisible({ timeout: 2000 });
  await expect(goal).toBeEnabled();
});
