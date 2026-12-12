import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, waitForWorkbench } from "../../../tests/workbench/fixtures.ts";

test("activating a draft initializes its selected agent before sending the first message", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await expect(page.getByRole("button", { name: "Select model", exact: true })).toHaveText("Mock");
  await composer.fill("Check first agent activation");
  await composer.press("Enter");
  try {
    await expect(page.getByRole("region", { name: "Messages", exact: true }))
      .toContainText("Processed: Check first agent activation", { timeout: 15_000 });
    await expect(page.getByText(/presetId is not defined/)).toHaveCount(0);
  } finally {
    const directory = process.env.HARNESS_UX_EVIDENCE;
    if (directory) {
      mkdirSync(directory, { recursive: true });
      await page.screenshot({ path: join(directory, "first-agent-activation.png"), animations: "disabled" });
    }
  }
  await page.getByRole("button", { name: "Stop response", exact: true }).click();
});
