import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("converts Codex AgentMailMessage to UserMessage so DeepSeek thinking-mode requests never emit thinking-less assistant turns", async () => {
  const modules = await createHarnessModules();
  try {
    const [
      di,
      llm,
      agentLoop,
      contextMod,
      sqliteMod,
      linkedTreeMod,
      sessionsMod,
      digestMod,
      modelProviderMod,
      modelMod,
      modelSelectionMod,
      subagentMod,
      codexMultiAgentMod,
      codexMultiAgentSetups,
      deepseekLlmMod,
      variantsMod,
    ] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
        "/packages/agent-loop/src/index.ts",
      ),
      modules.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      ),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
        "/packages/linked-tree/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
        "/packages/session-manager/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
        "/packages/session-digest/src/index.ts",
      ),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
      modules.load<typeof import("../../packages/model/src/index.ts")>("/packages/model/src/index.ts"),
      modules.load<typeof import("../../packages/model-selection/src/index.ts")>(
        "/packages/model-selection/src/index.ts",
      ),
      modules.load<typeof import("../../packages/subagent/src/index.ts")>(
        "/packages/subagent/src/index.ts",
      ),
      modules.load<typeof import("../../packages/codex-multi-agent/src/index.ts")>(
        "/packages/codex-multi-agent/src/index.ts",
      ),
      modules.load<typeof import("../../packages/codex-multi-agent/src/setups.ts")>(
        "/packages/codex-multi-agent/src/setups.ts",
      ),
      modules.load<typeof import("../../packages/deepseek-llm/src/index.ts")>(
        "/packages/deepseek-llm/src/index.ts",
      ),
      modules.load<typeof import("../../packages/variants/src/index.ts")>(
        "/packages/variants/src/index.ts",
      ),
    ]);

    const capturedPayloads: Array<{
      readonly thinking?: { readonly type: string };
      readonly messages: ReadonlyArray<{
        readonly role: string;
        readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
      }>;
    }> = [];

    const mockFetch: typeof fetch = async (url, init) => {
      if (String(url).endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "deepseek-flash" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      capturedPayloads.push(JSON.parse(String(init?.body ?? "{}")));
      const sse = [
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"model":"deepseek-flash","stop_reason":null,"usage":{"input_tokens":10,"output_tokens":1}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Summarizing explorer."}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Summary ready."}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":5}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ].join("");
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    };

    const root = di.Scope.createRoot();
    root.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
      linkedTreeMod.LinkedTree,
      sessionsMod.SessionManager,
      digestMod.SessionDigestStore,
      modelProviderMod.ModelProviderManager,
    ]);
    root.setup(() => {
      di.inject(sessionsMod.SessionManager).hooks.setup.use(({ id }, next) => {
        di.useServices([
          di.createDescriptor(digestMod.SessionDigestService, { id }),
          contextMod.Context,
          modelSelectionMod.ModelSelectionService,
          agentLoop.AgentLoop,
          subagentMod.SubagentService,
          codexMultiAgentMod.CodexMultiAgentService,
        ]);
        codexMultiAgentSetups.useCodexMultiAgentBatchMessagesHook();
        next();
      });
    });

    try {
      await root.ready();
      const providerScope = root
        .get(modelProviderMod.ModelProviderManager)
        .createProviderScope("deepseek");
      providerScope.provide(
        modelProviderMod.ModelProvider,
        di.createDescriptor(deepseekLlmMod.DeepSeekLlmProvider, {
          baseUrl: "https://example.test/v1",
          fetch: mockFetch,
        }),
      );
      await providerScope.ready();
      const sm = root.get(sessionsMod.SessionManager);
      const id = await sm.create();
      const sessionScope = sm.sessions.get(id)!.scope;
      await sessionScope.ready();

      const selection = sessionScope.get(modelSelectionMod.ModelSelectionService);
      selection.select(selection.models[0]!.id);
      selection.modelScope
        ?.getOptional(variantsMod.ExtensibleFields)
        ?.set(modelSelectionMod.ReasoningField, "high");

      const loop = sessionScope.get(agentLoop.AgentLoop);
      const callId = "call_spawn_1" as never;
      const history = [
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Spawn explorer" })] }),
        llm.AssistantMessage.create({
          provider: "deepseek",
          model: "deepseek-flash",
          content: [
            llm.ThinkingBlock.create({ thinking: "Spawning explorer." }),
            llm.ToolCallBlock.create({
              id: callId,
              name: "spawn_agent",
              arguments: '{"task_name":"explorer","message":"inspect"}',
            }),
          ],
        }),
        llm.ToolResultMessage.create({
          toolCallId: callId,
          toolName: "spawn_agent",
          content: [llm.TextBlock.create({ text: '{"task_name":"/root/explorer"}' })],
        }),
        subagentMod.AgentMailMessage.create({
          kind: "FINAL_ANSWER",
          sender: "/root/explorer",
          recipient: "/root",
          content: [llm.TextBlock.create({ text: "Exports: add, mul" })],
        }),
      ];

      const prepared = await loop.hooks.prepareMessages.run(history, (h) => h);
      expect(prepared.some((m) => m instanceof subagentMod.AgentMailMessage)).toBe(false);
      const mailMsg = prepared.at(-1);
      expect(mailMsg).toBeInstanceOf(llm.UserMessage);

      const stream = selection.stream({
        messages: prepared,
        usageSource: modelMod.UnknownModelUsageSource.create({}),
      });
      for await (const _chunk of stream) {
        // drain
      }

      expect(capturedPayloads).toHaveLength(1);
      const payload = capturedPayloads[0]!;
      expect(payload.thinking).toEqual({ type: "enabled" });
      for (const msg of payload.messages) {
        if (msg.role === "assistant") {
          expect(msg.content[0]?.type).toBe("thinking");
        }
      }
      expect(payload.messages.at(-1)?.role).toBe("user");
      expect(
        payload.messages.at(-1)?.content.some((b) => b.text?.includes("Exports: add, mul")),
      ).toBe(true);
    } finally {
      root.dispose();
    }
  } finally {
    await modules.close();
  }
});
