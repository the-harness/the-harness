import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AgentContext, SessionNotification } from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

describe("acp-server prompt transcript streaming", () => {
  it("streams text, thinking, and errors and completes on the run-end outcome without hanging", { timeout: 15_000 }, async () => {
    const dir = createTempDir("acp-prompt-stream-");
    const modules = await createHarnessModules();
    try {
      const [acpScopeMod, acpServerMod, brandMod, di, llmMod, modelMod, modelProviderMod] =
        await Promise.all([
          modules.load<typeof import("../../apps/acp/src/scope.ts")>("/apps/acp/src/scope.ts"),
          modules.load<typeof import("../../packages/acp-server/src/index.ts")>(
            "/packages/acp-server/src/index.ts",
          ),
          modules.load<typeof import("../../packages/brand/src/index.ts")>(
            "/packages/brand/src/index.ts",
          ),
          modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
          modules.load<typeof import("../../packages/llm/src/index.ts")>(
            "/packages/llm/src/index.ts",
          ),
          modules.load<typeof import("../../packages/model/src/index.ts")>(
            "/packages/model/src/index.ts",
          ),
          modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
            "/packages/model-provider/src/index.ts",
          ),
        ]);

      const modelId = brandMod.brand<import("../../packages/model/src/index.ts").ModelId>(
        "mock-acp/echo",
      );
      const providerId = brandMod.brand<
        import("../../packages/model/src/index.ts").ModelProviderId
      >("mock-acp");

      let shouldError = false;

      class MockAcpProvider extends modelProviderMod.ModelProvider {
        readonly models = [
          modelMod.LlmModelInfo.create({
            id: modelId,
            provider: providerId,
            name: "Mock ACP Echo",
          }),
        ];

        override setupModel(requestedId: typeof modelId): void {
          di.useServices([
            [
              modelMod.ModelService,
              di.createDescriptor(modelProviderMod.DelegatingModelService, requestedId, {
                models: this.models,
                stream: () => {
                  const thinkingBlock = llmMod.ThinkingBlock.create({ thinking: "thinking..." });
                  const textBlock = llmMod.TextBlock.create({ text: "hello from acp" });
                  const response = shouldError
                    ? {
                        message: llmMod.AssistantMessage.create({ content: [] }),
                        error: llmMod.UnknownErrorInfo.create({
                          message: "simulated provider error",
                          retryable: false,
                        }),
                      }
                    : {
                        message: llmMod.AssistantMessage.create({
                          content: [thinkingBlock, textBlock],
                        }),
                      };
                  return {
                    async *[Symbol.asyncIterator]() {
                      yield llmMod.StreamStartChunk.create({});
                      if (!shouldError) {
                        yield llmMod.ThinkingStartChunk.create({ index: 0 });
                        yield llmMod.ThinkingDeltaChunk.create({ index: 0, delta: "thinking..." });
                        yield llmMod.ThinkingEndChunk.create({ index: 0, block: thinkingBlock });
                        yield llmMod.TextStartChunk.create({ index: 1 });
                        yield llmMod.TextDeltaChunk.create({ index: 1, delta: "hello " });
                        yield llmMod.TextDeltaChunk.create({ index: 1, delta: "from acp" });
                        yield llmMod.TextEndChunk.create({ index: 1, block: textBlock });
                      }
                      yield llmMod.StreamFinishChunk.create({ response });
                    },
                    result: async () => response,
                  };
                },
              }),
            ],
          ]);
        }
      }

      const root = acpScopeMod.createAcpScope({ dbPath: ":memory:" });
      try {
        await root.ready();
        const providerScope = root
          .get(modelProviderMod.ModelProviderManager)
          .createProviderScope(providerId);
        providerScope.provide(modelProviderMod.ModelProvider, MockAcpProvider);
        await root.ready();

        const server = new acpServerMod.AcpServer(root, { defaultModelId: modelId });
        server.initialize({ protocolVersion: 1, clientCapabilities: {} });

        const updates: SessionNotification[] = [];
        const client = {
          notify: async (_method: string, notification: SessionNotification) => {
            updates.push(notification);
          },
        } as unknown as AgentContext;

        const created = await server.newSession({ cwd: dir, mcpServers: [] }, client);
        const result = await server.prompt(
          {
            sessionId: created.sessionId,
            prompt: [{ type: "text", text: "say hello" }],
          },
          client,
        );

        expect(result.stopReason).toBe("end_turn");

        const thoughtText = updates
          .filter((n) => n.update.sessionUpdate === "agent_thought_chunk")
          .map((n) =>
            n.update.sessionUpdate === "agent_thought_chunk" && n.update.content.type === "text"
              ? n.update.content.text
              : "",
          )
          .join("");
        const messageText = updates
          .filter((n) => n.update.sessionUpdate === "agent_message_chunk")
          .map((n) =>
            n.update.sessionUpdate === "agent_message_chunk" && n.update.content.type === "text"
              ? n.update.content.text
              : "",
          )
          .join("");

        expect(thoughtText).toBe("thinking...");
        expect(messageText).toBe("hello from acp");

        shouldError = true;
        await expect(
          server.prompt(
            {
              sessionId: created.sessionId,
              prompt: [{ type: "text", text: "trigger error" }],
            },
            client,
          ),
        ).rejects.toThrow("simulated provider error");
      } finally {
        root.dispose();
      }
    } finally {
      await modules.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects immediately when no model is selected instead of hanging", { timeout: 15_000 }, async () => {
    const dir = createTempDir("acp-prompt-no-model-");
    const modules = await createHarnessModules();
    try {
      const [acpScopeMod, acpServerMod] = await Promise.all([
        modules.load<typeof import("../../apps/acp/src/scope.ts")>("/apps/acp/src/scope.ts"),
        modules.load<typeof import("../../packages/acp-server/src/index.ts")>(
          "/packages/acp-server/src/index.ts",
        ),
      ]);

      const root = acpScopeMod.createAcpScope({ dbPath: ":memory:" });
      try {
        await root.ready();
        const server = new acpServerMod.AcpServer(root);
        server.initialize({ protocolVersion: 1, clientCapabilities: {} });

        const client = {
          notify: async () => {},
        } as unknown as AgentContext;

        const created = await server.newSession({ cwd: dir, mcpServers: [] }, client);
        await expect(
          server.prompt(
            {
              sessionId: created.sessionId,
              prompt: [{ type: "text", text: "hello without model" }],
            },
            client,
          ),
        ).rejects.toThrow("No model selected");
      } finally {
        root.dispose();
      }
    } finally {
      await modules.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
