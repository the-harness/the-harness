import { expect, test } from "./fixtures.ts";
import { capture, fixture, open } from "./composer-next-helpers.ts";

test("slash command catalog refresh keeps a valid active suggestion", async ({ page }) => {
  const input = await open(page);
  await input.fill("/");
  await input.press("ArrowDown");
  await fixture(page, "shrinkCommands");
  await input.press("Enter");
  await capture(page, "slash-catalog-refresh");
  await expect(input).toHaveValue("/a-very-long-command-name-that-should-fit-within-a-narrow-composer ");
});

test("filtering slash commands reveals the first active suggestion after scrolling", async ({ page }) => {
  const input = await open(page);
  await fixture(page, "manyCommands");
  await input.fill("/");
  const menu = page.getByRole("listbox", { name: "Slash commands", exact: true });
  await menu.evaluate(el => el.scrollTop = el.scrollHeight);
  await input.fill("/keep");
  await capture(page, "slash-filter-scroll");
  const first = await menu.getByRole("option").first().boundingBox();
  const bounds = await menu.boundingBox();
  expect(first!.y).toBeGreaterThanOrEqual(bounds!.y);
});

test("the send button requests required slash command arguments before execution", async ({ page }) => {
  const input = await open(page);
  await fixture(page, "argumentCommand");
  await input.fill("/needs-args");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await capture(page, "slash-required-arguments");
  expect(await fixture(page, "executionCount")).toBe(0);
  await expect(input).toHaveValue("/needs-args ");
  await expect(input).toBeFocused();
  await input.fill("/needs-args project");
  await input.press("Enter");
  expect(await fixture(page, "executionCount")).toBe(1);
});
