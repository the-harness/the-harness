import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

const fixture = "/tests/terminal-inventory.fixture.ts";
const evidence = process.env.HARNESS_TERMINAL_INVENTORY_EVIDENCE;
async function capture(page: Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png`, animations: "disabled" });
}
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 360 });
  await page.goto("/tests/terminal-inventory.fixture.html");
  await expect(page.getByRole("button", { name: "Existing", exact: true })).toBeVisible();
});

test("a late inventory response cannot replace a newer list", async ({ page }) => {
  await page.evaluate(async (path) => {
    const module = await import(path);
    module.refreshHeld();
    module.refreshHeld();
  }, fixture);
  await expect.poll(() => page.evaluate(async (path) => (await import(path)).readCount(), fixture)).toBe(2);
  await page.evaluate(async (path) => {
    const module = await import(path);
    module.publishInventory(["Existing", "Current"]);
    module.releaseRead(1, ["Existing", "Current"]);
  }, fixture);
  await expect(page.getByRole("button", { name: "Current", exact: true })).toBeVisible();
  await page.evaluate(async (path) => (await import(path)).releaseRead(0, ["Existing"]), fixture);
  await page.waitForTimeout(100);
  await capture(page, "inventory-latest-response");
  await expect(page.getByRole("button", { name: "Current", exact: true })).toBeVisible();
});

for (const action of ["create", "kill", "exit"] as const) {
  test(`a held inventory response preserves a local ${action}`, async ({ page }) => {
    await page.evaluate(async (path) => (await import(path)).refreshHeld(), fixture);
    await expect.poll(() => page.evaluate(async (path) => (await import(path)).readCount(), fixture)).toBe(1);
    await page.evaluate(async ({ path, action }) => {
      const module = await import(path);
      if (action === "create") await module.createNow();
      if (action === "kill") await module.killExisting();
      if (action === "exit") module.exitExisting();
      module.releaseRead(0, ["Existing"]);
    }, { path: fixture, action });
    await page.waitForTimeout(100);
    await capture(page, `inventory-local-${action}`);
    if (action === "create") await expect(page.getByRole("button", { name: "Created", exact: true })).toBeVisible();
    if (action === "kill") await expect(page.getByRole("button", { name: "Existing", exact: true })).toHaveCount(0);
    if (action === "exit") await expect(page.getByText("exited", { exact: true })).toBeVisible();
  });
}

test("a create response reuses an already listed terminal", async ({ page }) => {
  await page.evaluate(async (path) => {
    const module = await import(path);
    module.createHeld();
    await module.refreshNow();
  }, fixture);
  await expect(page.getByRole("button", { name: "Created", exact: true })).toHaveCount(1);
  await page.evaluate(async (path) => (await import(path)).releaseCreate(), fixture);
  await page.waitForTimeout(100);
  await capture(page, "inventory-create-identity");
  await expect(page.getByRole("button", { name: "Created", exact: true })).toHaveCount(1);
});
