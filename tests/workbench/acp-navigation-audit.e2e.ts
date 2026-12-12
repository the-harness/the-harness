import { expect, test, capture } from "./integration-audit.fixture.ts";

test("ACP keeps navigation disabled while a save is pending", async ({ page }) => {
  await page.goto("/tests/integrations-panel.fixture.html");
  const panel = page.getByRole("region", { name: "ACP agents", exact: true });
  await panel.getByRole("button", { name: "Add Agent", exact: true }).click();
  await panel.getByLabel("Identifier", { exact: true }).fill("pending-agent");
  await panel.getByLabel("Name", { exact: true }).fill("Pending agent");
  await panel.getByLabel("Command", { exact: true }).fill("agent");
  await panel.getByRole("button", { name: "Add Agent", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Saving…", exact: true })).toBeVisible();
  await capture(page, "acp-pending-back");
  await expect(panel.getByRole("button", { name: "Back to ACP agents" })).toBeDisabled();
});
