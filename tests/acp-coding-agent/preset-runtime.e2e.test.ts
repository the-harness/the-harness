import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createAcpAgentPreset } from "../../packages/acp-coding-agent/src/preset.ts";
import { AgentPresetRegistry } from "../../packages/agent-preset/src/index.ts";
import { useAgentPresetPrepareHook } from "../../packages/agent-preset/src/setups.ts";
import { brand } from "../../packages/brand/src/index.ts";
import { CwdService } from "../../packages/cwd/src/index.ts";
import { Scope, createDescriptor, useServices } from "../../packages/di/src/index.ts";
import { TextBlock, TextDeltaChunk, UserMessage } from "../../packages/llm/src/index.ts";
import { UnknownModelUsageSource } from "../../packages/model/src/index.ts";
import { ModelProviderManager } from "../../packages/model-provider/src/index.ts";
import { ModelSelectionService } from "../../packages/model-selection/src/index.ts";
import { SessionDigestStore } from "../../packages/session-digest/src/index.ts";
import { SessionManager } from "../../packages/session-manager/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";

let dir: string;
let mockAgentScript: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "acp-preset-runtime-"));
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

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("AcpAgentPreset runtime", () => {
  it("streams a prompt when current model is null without scope.get or no-model errors", async () => {
    const root = Scope.createRoot({ id: "acp-preset-test" });
    try {
      const presetId = brand("mock-acp");
      root.setup(() => {
        useServices([
          createDescriptor(SqliteService, { path: ":memory:" }),
          ModelProviderManager,
          AgentPresetRegistry,
          SessionManager,
          SessionDigestStore,
        ]);
        root.get(AgentPresetRegistry).usePreset(
          createAcpAgentPreset({
            id: presetId,
            name: "Mock ACP",
            command: process.execPath,
            args: [mockAgentScript],
            cwd: dir,
          }),
        );
        root.get(SessionManager).hooks.setup.use((_, next) => {
          useServices([createDescriptor(CwdService, dir), ModelSelectionService]);
          next();
        });
        useAgentPresetPrepareHook();
      });
      await root.ready();

      const manager = root.get(SessionManager);
      const sessionId = await manager.create();
      const session = manager.sessions.get(sessionId)!;
      await session.scope.ready();

      const selection = session.scope.get(ModelSelectionService);
      expect(selection.current).toBeNull();

      const userMessage = UserMessage.create({ content: [TextBlock.create({ text: "ping" })] });

      const stream = selection.stream({
        messages: [userMessage],
        usageSource: UnknownModelUsageSource.create({}),
      });
      let text = "";
      for await (const chunk of stream) {
        if (chunk instanceof TextDeltaChunk) text += chunk.delta;
      }
      expect(text).toBe("pong from mock acp");

      session.scope.dispose();
      expect(selection.modelScope).toBeUndefined();
    } finally {
      root.dispose();
    }
  });
});
