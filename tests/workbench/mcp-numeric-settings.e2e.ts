import { expect, test, screenshot, openMcp, rejectWrites } from "./integration-settings.fixture.ts";

test("MCP rejects fractional timeouts without silently rounding", async ({ page }) => {
  const writes = rejectWrites(page, "/rpc/mcp.save");
  const panel = await openMcp(page);
  await panel.getByRole("textbox", { name: "Command", exact: true }).fill("node");
  await panel.getByText("Advanced", { exact: true }).click();
  await panel.getByLabel("Startup timeout (ms)", { exact: true }).fill("1000.5");
  await panel.getByRole("button", { name: "Add Server", exact: true }).click();
  await screenshot(page, "mcp-fractional-timeout");
  await expect(panel.getByRole("alert")).toBeVisible();
  expect(writes).toHaveLength(0);
  await expect(panel.getByRole("alert")).toContainText(/integer|int/i);
  await panel.getByLabel("Startup timeout (ms)", { exact: true }).fill("1000");
  await panel.getByRole("button", { name: "Add Server", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
});
