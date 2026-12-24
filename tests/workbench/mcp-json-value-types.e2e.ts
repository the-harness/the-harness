import { expect, test, open, call, capture } from "./integrations-next.fixture.ts";

for (const [field, configuration] of [
  ["args", { command: "node", args: [{ flag: true }] }],
  ["env", { command: "node", env: { API_TOKEN: { nested: true } } }],
  ["headers", { type: "http", url: "https://mcp.example.test", headers: { Authorization: 42 } }],
] as const) {
  test(`MCP JSON rejects lossy ${field} values before saving or testing`, async ({ page }) => {
    await open(page, "mcp");
    await page.getByRole("tab", { name: "JSON", exact: true }).click();
    await page.getByRole("textbox", { name: "MCP JSON configuration" }).fill(JSON.stringify(configuration, null, 2));
    await page.getByRole("button", { name: "Test Connection", exact: true }).click();
    await capture(page, `mcp-json-${field}-type`);
    await expect(page.getByRole("alert").last()).toContainText(`Invalid ${field}`);
    expect(await call(page, "calls")).toHaveLength(0);
    await page.getByRole("button", { name: "Add Server", exact: true }).click();
    expect(await call(page, "calls")).toHaveLength(0);
    await page.getByRole("tab", { name: "Form", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "MCP JSON configuration" })).toBeVisible();
  });
}
