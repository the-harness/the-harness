import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

let dir: string;
let mockAgentScript: string;

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "acp-wb-echo-"));
  mockAgentScript = join(dir, "mock-acp-agent.mjs");
  writeFileSync(
    mockAgentScript,
    `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "mock-acp", version: "0.1.0" },
        agentCapabilities: {},
        authMethods: [],
      },
    }) + "\\n");
  } else if (msg.method === "session/new") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { sessionId: "mock-session-1" },
    }) + "\\n");
  } else if (msg.method === "session/prompt") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "pong from mock acp" },
        },
      },
    }) + "\\n");
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { stopReason: "end_turn" },
    }) + "\\n");
  }
});
`,
  );
});

test.afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("ACP session echoes sent user message and assistant reply", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await waitForWorkbench(page);

  // Open Manage ACP Agents via Command Palette
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page.getByRole("combobox").fill(">Manage ACP Agents");
  await page.getByRole("option", { name: /Manage ACP Agents/ }).click();

  await page.getByRole("button", { name: "Add Agent" }).click();
  await page.getByRole("textbox", { name: "Identifier", exact: true }).fill("mock-acp");
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Mock ACP");
  await page.getByRole("textbox", { name: "Command", exact: true }).fill(process.execPath);
  await page.getByText("Arguments & environment variables").click();
  await page.getByRole("textbox", { name: /Arguments/ }).fill(mockAgentScript);
  await page.getByRole("button", { name: "Add Agent" }).click();
  await expect(page.getByRole("button", { name: "Configure Mock ACP" })).toBeVisible();
  await page.keyboard.press("Escape");

  // New chat
  await page.keyboard.press("ControlOrMeta+n");

  const trigger = page.getByRole("button", { name: "Select agent preset", exact: true });
  await expect(trigger).not.toContainText("No preset", { timeout: 30_000 });
  await trigger.click();
  await page.getByRole("menuitemradio", { name: /Mock ACP/ }).click();
  await expect(trigger).toContainText("Mock ACP");

  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("hello acp echo");
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeEnabled();
  await composer.press("Enter");

  const transcript = page.locator(".transcript");
  await expect(transcript.getByText("hello acp echo")).toBeVisible({ timeout: 5_000 });
  await expect(transcript.getByText("pong from mock acp")).toBeVisible({ timeout: 5_000 });
});
