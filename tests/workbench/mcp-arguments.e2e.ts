import { mkdirSync } from "node:fs";
import { expect, test } from "./fixtures.ts";

const evidence = process.env.MCP_EVIDENCE;
async function capture(page: import("@playwright/test").Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png` });
}

test("MCP command paste preserves quoted arguments", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page.getByText("MCP: Manage Servers", { exact: true }).click();
  const panel = page.getByRole("region", { name: "MCP servers" });
  await panel.getByRole("button", { name: "Add Server", exact: true }).click();
  const command = panel.getByRole("textbox", { name: "Command", exact: true });
  await command.evaluate((input) => {
    const data = new DataTransfer();
    data.setData("text", 'node "path with spaces/server.js" ""');
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await capture(page, "mcp-pasted-command");
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  const config = JSON.parse(await panel.getByRole("textbox", { name: "MCP JSON configuration" }).inputValue());
  expect(Object.values(config.mcpServers)[0]).toMatchObject({ command: "node", args: ["path with spaces/server.js", ""] });
});

test("MCP argument editing preserves literal quote and escape characters", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page.getByText("MCP: Manage Servers", { exact: true }).click();
  const panel = page.getByRole("region", { name: "MCP servers" });
  await panel.getByRole("button", { name: "Add Server", exact: true }).click();
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  const json = panel.getByRole("textbox", { name: "MCP JSON configuration" });
  const args = ['"literal"', 'C:\\server\\entry.js', '\\"'];
  await json.fill(JSON.stringify({ command: "node", args }));
  await panel.getByRole("tab", { name: "Form", exact: true }).click();
  await capture(page, "mcp-literal-arguments");
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  const result = JSON.parse(await json.inputValue());
  expect(Object.values(result.mcpServers)[0]).toMatchObject({ args });
});
