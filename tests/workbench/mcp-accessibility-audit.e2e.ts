import { expect, test, capture, open } from "./integration-audit.fixture.ts";

test("MCP environment and header editors expose distinct input names", async ({ page }) => {
  const panel = await open(page);
  await panel.getByRole("button", { name: "Add variable" }).click();
  await capture(page, "mcp-kv-labels");
  await expect(panel.getByRole("textbox", { name: "Environment variable 1 key", exact: true })).toBeVisible();
  await expect(panel.getByRole("textbox", { name: "Environment variable 1 value", exact: true })).toBeVisible();
  await panel.getByRole("radio", { name: "HTTP", exact: true }).click();
  await panel.getByRole("button", { name: "Add header" }).click();
  await expect(panel.getByRole("textbox", { name: "Header 1 name", exact: true })).toBeVisible();
  await expect(panel.getByRole("textbox", { name: "Header 1 value", exact: true })).toBeVisible();
});