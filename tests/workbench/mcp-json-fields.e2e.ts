import { mkdirSync } from "node:fs";
import { expect, test } from "./fixtures.ts";

const evidence = process.env.MCP_EVIDENCE;
async function capture(page: import("@playwright/test").Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png` });
}

test("MCP JSON import removes omitted environment and headers", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page.getByText("MCP: Manage Servers", { exact: true }).click();
  const panel = page.getByRole("region", { name: "MCP servers" });
  await panel.getByRole("button", { name: "Add Server", exact: true }).click();
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  const json = panel.getByRole("textbox", { name: "MCP JSON configuration" });
  await json.fill(JSON.stringify({ command: "node", env: { REMOVED: "old" } }));
  await panel.getByRole("tab", { name: "Form", exact: true }).click();
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  await json.fill(JSON.stringify({ command: "node" }));
  await panel.getByRole("tab", { name: "Form", exact: true }).click();
  await capture(page, "mcp-json-env-removal");
  await expect(panel.getByPlaceholder("KEY", { exact: true })).toHaveCount(0);
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  await json.fill(JSON.stringify({ type: "http", url: "https://mcp.example.test", headers: { Removed: "old" } }));
  await panel.getByRole("tab", { name: "Form", exact: true }).click();
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  await json.fill(JSON.stringify({ type: "http", url: "https://mcp.example.test" }));
  await panel.getByRole("tab", { name: "Form", exact: true }).click();
  await expect(panel.getByPlaceholder("Header-Name", { exact: true })).toHaveCount(0);
});
