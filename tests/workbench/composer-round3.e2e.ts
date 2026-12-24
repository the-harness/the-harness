import { mkdirSync } from "node:fs";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";
const evidence = process.env.COMPOSER_EVIDENCE;
async function capture(page: Page, id: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${id}.png` });
}
async function openChat(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await expect.poll(() => page.evaluate(async () => (await import("/tests/composer-round3.fixture.ts")).catalogsReady()), { timeout: 30000 }).toBe(true);
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  const input = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await expect(input).toBeVisible();
  return input;
}

test("failed slash commands retain their text and arguments for retry", async ({ page }) => {
  const input = await openChat(page);
  await page.evaluate(async () => (await import("/tests/composer-round3.fixture.ts")).installFailureCommand());
  await input.fill("/failure-fixture please keep these arguments");
  await input.press("Enter");
  await expect(page.getByText("Fixture command could not complete", { exact: true }).first()).toBeVisible();
  await capture(page, "failed-command");
  await expect(input).toHaveValue("/failure-fixture please keep these arguments");
});

test("removing the focused last attachment returns focus to message entry", async ({ page }) => {
  const input = await openChat(page);
  await page.locator('input[type="file"]').setInputFiles({ name: "sample.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jYfcAAAAASUVORK5CYII=", "base64") });
  const remove = page.getByRole("button", { name: "Remove sample.png", exact: true });
  await expect(remove).toBeAttached();
  await remove.focus();
  await remove.press("Enter");
  await expect(remove).toHaveCount(0);
  await capture(page, "attachment-focus");
  await expect(input).toBeFocused();
});

test("keyboard focused slash options support arrow navigation", async ({ page }) => {
  await openChat(page);
  const input = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await input.fill("/");
  const options = page.getByRole("listbox", { name: "Slash commands" }).getByRole("option");
  await options.first().focus();
  await options.first().press("ArrowDown");
  await capture(page, "slash-option-arrow");
  await expect(options.nth(1)).toBeFocused();
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
});

test("queueing with the button keeps typing in message entry", async ({ page }) => {
  const input = await openChat(page);
  await input.fill("Start queue focus task");
  await input.press("Enter");
  await expect(page.getByRole("button", { name: "Stop response", exact: true })).toBeVisible();
  await input.fill("Queued focus message");
  await page.getByRole("button", { name: "Queue message", exact: true }).click();
  await expect(input).toHaveValue("");
  await page.keyboard.type("Continue typing");
  await capture(page, "queue-focus");
  await expect(input).toHaveValue("Continue typing");
});
