import { expect, test, waitForWorkbench } from "../../../tests/workbench/fixtures.ts";

test("queues a follow-up message mid-stream, displays it, and restores it after reload", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await expect(page.getByRole("button", { name: "Select model", exact: true })).toHaveText("Mock");
  await composer.fill("First turn slow stream");
  await composer.press("Enter");
  await expect(page.getByRole("region", { name: "Messages", exact: true }))
    .toContainText("Processed: First turn slow stream", { timeout: 15_000 });

  await composer.fill("Queued follow-up message");
  await expect(page.getByRole("button", { name: "Queue message", exact: true })).toBeEnabled();
  await composer.press("Enter");

  const queued = page.getByRole("region", { name: "Queued messages", exact: true });
  await expect(queued).toContainText("Queued follow-up message", { timeout: 5_000 });

  // Reloading mid-stream must re-sync and keep showing the queued follow-up.
  await page.reload();
  await waitForWorkbench(page);
  await expect(queued).toContainText("Queued follow-up message", { timeout: 15_000 });

  await page.getByRole("button", { name: "Stop response", exact: true }).click();
});
