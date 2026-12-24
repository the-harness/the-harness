import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, waitForWorkbench } from "../../../tests/workbench/fixtures.ts";

test("a fresh web backend can create a conversation", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page.getByRole("combobox", { name: "Search commands", exact: true }).fill(">New conversation");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Message Harness", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Select model", exact: true })).toHaveText("Mock");
  await expect(page.getByRole("region", { name: "Messages", exact: true })).toBeVisible();

  const evidence = process.env.HARNESS_UX_SCREENSHOTS;
  if (evidence) {
    mkdirSync(evidence, { recursive: true });
    await page.mouse.move(1400, 850);
    await page.screenshot({ path: join(evidence, "after-new-conversation.png"), animations: "disabled" });
  }
});
