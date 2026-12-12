import { expect, test, capture, open, intercept } from "./integration-audit.fixture.ts";

test("MCP JSON imports and exports timeout and tool filter settings", async ({ page }) => {
  const panel = await open(page);
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  const json = panel.getByRole("textbox", { name: "MCP JSON configuration" });
  const advanced = { startupTimeoutMs: 45000, toolTimeoutMs: 90000, enabledTools: ["read"], disabledTools: ["write"] };
  await json.fill(JSON.stringify({ command: "node", ...advanced }));
  await panel.getByRole("tab", { name: "Form", exact: true }).click();
  await panel.getByText("Advanced", { exact: true }).click();
  await capture(page, "mcp-json-advanced");
  await expect(panel.getByLabel("Startup timeout (ms)")).toHaveValue("45000");
  await expect(panel.getByLabel("Tool timeout (ms)")).toHaveValue("90000");
  await expect(panel.getByLabel("Enabled tools (comma-separated, optional)")).toHaveValue("read");
  await expect(panel.getByLabel("Disabled tools (comma-separated, optional)")).toHaveValue("write");
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  expect(Object.values(JSON.parse(await json.inputValue()).mcpServers)[0]).toMatchObject(advanced);
});

test("MCP JSON honors authentication and secret edits", async ({ page }) => {
  const calls = await intercept(page, { "rpc:mcp.test": { ok: true, latencyMs: 1, toolCount: 0, resourceCount: 0, promptCount: 0 } });
  const panel = await open(page);
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  const json = panel.getByRole("textbox", { name: "MCP JSON configuration" });
  await json.fill(JSON.stringify({ type: "http", url: "https://example.test/mcp", authMode: "bearer", bearerToken: "fixture-token" }));
  await panel.getByRole("tab", { name: "Form", exact: true }).click();
  await capture(page, "mcp-json-auth");
  await expect(panel.getByLabel("Bearer token", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Test Connection", exact: true }).click();
  await expect.poll(() => calls["rpc:mcp.test"]?.[0]).toMatchObject({ authMode: "bearer", bearerToken: "fixture-token" });
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  await json.fill(JSON.stringify({ type: "http", url: "https://example.test/mcp", authMode: "none" }));
  await panel.getByRole("tab", { name: "Form", exact: true }).click();
  await expect(panel.getByLabel("Bearer token", { exact: true })).toHaveCount(0);
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  const oauth = { clientId: "fixture-client", clientSecret: "fixture-secret", scopes: ["read"], callbackPort: 12345 };
  await json.fill(JSON.stringify({ type: "http", url: "https://example.test/mcp", oauth }));
  await panel.getByRole("tab", { name: "Form", exact: true }).click();
  await expect(panel.getByLabel("Client Secret (optional)", { exact: true })).toHaveValue("fixture-secret");
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  expect(Object.values(JSON.parse(await json.inputValue()).mcpServers)[0]).toMatchObject({ authMode: "oauth", oauth });
  await json.fill(JSON.stringify({ type: "http", url: "https://example.test/mcp", authMode: "none", oauth }));
  await panel.getByRole("tab", { name: "Form", exact: true }).click();
  await expect(panel.getByLabel("Client Secret (optional)", { exact: true })).toHaveCount(0);
});

test("MCP rejects malformed JSON argument arrays before testing or saving", async ({ page }) => {
  const calls = await intercept(page, { "rpc:mcp.test": new Error("Invalid configuration reached server"), "rpc:mcp.save": new Error("Invalid configuration reached server") });
  const panel = await open(page);
  await panel.getByLabel("Command", { exact: true }).fill("node");
  await panel.getByLabel("Arguments", { exact: true }).fill('["unfinished"');
  await panel.getByRole("button", { name: "Test Connection", exact: true }).click();
  await capture(page, "mcp-invalid-args");
  await expect(panel.getByText("Arguments must be a JSON array of strings.", { exact: true })).toBeVisible();
  expect(calls["rpc:mcp.test"] ?? []).toHaveLength(0);
  await panel.getByRole("button", { name: "Add Server", exact: true }).click();
  expect(calls["rpc:mcp.save"] ?? []).toHaveLength(0);
  await panel.getByRole("tab", { name: "JSON", exact: true }).click();
  await expect(panel.getByLabel("Arguments", { exact: true })).toBeVisible();
});