import { expect, test, screenshot, openMcp, rejectWrites } from "./integration-settings.fixture.ts";

test("MCP rejects case insensitive duplicate HTTP headers", async ({ page }) => {
  const writes = rejectWrites(page, "/rpc/mcp.save");
  const panel = await openMcp(page);
  await panel.getByRole("radio", { name: "HTTP", exact: true }).click();
  await panel.getByLabel("Server URL", { exact: true }).fill("https://mcp.example.test");
  await panel.getByRole("button", { name: "Add header", exact: true }).click();
  await panel.getByRole("button", { name: "Add header", exact: true }).click();
  await panel.getByPlaceholder("Header-Name", { exact: true }).nth(0).fill("Authorization");
  await panel.getByPlaceholder("Header-Name", { exact: true }).nth(1).fill("authorization");
  await panel.getByRole("button", { name: "Add Server", exact: true }).click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await screenshot(page, "mcp-duplicate-headers");
  expect(writes).toHaveLength(0);
  await expect(panel.getByRole("alert")).toContainText("duplicate key");
  await panel.getByPlaceholder("Header-Name", { exact: true }).nth(1).fill("X-Custom");
  await panel.getByRole("button", { name: "Add Server", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
});
