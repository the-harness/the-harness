import { expect, test, waitForWorkbench } from "../../../tests/workbench/fixtures.ts";

test("a fresh web workbench can send on the same model in two conversations", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await waitForWorkbench(page);
  await expect(page.getByRole("treeitem", { name: /^Scratch,/ })).toBeVisible({ timeout: 30_000 });

  await page
    .getByRole("region", { name: "Start", exact: true })
    .getByRole("button", { name: "New conversation", exact: true })
    .click();

  async function sendAndStop(text: string) {
    const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
    await expect(page.getByRole("button", { name: "Select model", exact: true })).toHaveText("Mock");
    await composer.fill(text);
    await composer.press("Enter");
    await expect(page.getByRole("region", { name: "Messages", exact: true }))
      .toContainText(`Processed: ${text}`);
    await page.getByRole("button", { name: "Stop response", exact: true }).click();
  }

  await sendAndStop("Startup check");
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page.getByRole("combobox", { name: "Search commands", exact: true }).fill(">New conversation");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();
  await sendAndStop("Second conversation");
});
