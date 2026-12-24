import { expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";


// Tool declarations reach the model as AddToolMessage entries, not request.tools.
function declaresTools(request: { readonly messages: readonly object[] }): boolean {
  return request.messages.some((message) => message.constructor.name === "AddToolMessage");
}

// create({ presetId }) is not part of CreateSessionInput; lock the preset into the digest while
// the session is still a draft so the preset setup runs on undraft.
async function createPresetSession(
  modules: Awaited<ReturnType<typeof createHarnessModules>>,
  root: ReturnType<typeof import("../../apps/web/src/server/scope.ts").createServerScope>,
  id: SessionId,
  presetId: string,
) {
  const sessions = await modules.load<
    typeof import("../../packages/session-manager/src/index.ts")
  >("/packages/session-manager/src/index.ts");
  const manager = root.get(sessions.SessionManager);
  await manager.create({ id, draft: true });
  const [presetMod, modelTypes, digestMod] = await Promise.all([
    modules.load<typeof import("../../packages/agent-preset/src/index.ts")>(
      "/packages/agent-preset/src/index.ts",
    ),
    modules.load<typeof import("../../packages/model-selection/src/types.ts")>(
      "/packages/model-selection/src/types.ts",
    ),
    modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
      "/packages/session-digest/src/index.ts",
    ),
  ]);
  const digest = manager.sessions.get(id)!.scope.get(digestMod.SessionDigestService);
  digest.set(
    presetMod.sessionPresetField,
    root.get(presetMod.AgentPresetRegistry).presets.get(presetId as never)!,
  );
  digest.set(modelTypes.sessionModelIdField, "mock" as never);
  manager.undraft(id);
  await manager.sessions.get(id)!.scope.ready();
  return manager.sessions.get(id)!.scope;
}

it("registers /compact and compacts the conversation on demand", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "0");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  const [web, chat, di, llm, models, mock, sessions, kimiCompaction] = await Promise.all([
    modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
      "/apps/web/src/server/scope.ts",
    ),
    modules.load<typeof import("../../packages/chat-control/src/index.ts")>(
      "/packages/chat-control/src/index.ts",
    ),
    modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
    modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
    modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
      "/packages/model-provider/src/index.ts",
    ),
    modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
      "/packages/mock-llm/src/index.ts",
    ),
    modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
      "/packages/session-manager/src/index.ts",
    ),
    modules.load<typeof import("../../packages/kimi-compaction/src/index.ts")>(
      "/packages/kimi-compaction/src/index.ts",
    ),
  ]);
  const root = web.createServerScope();
  const sessionId = brand<SessionId>("kimi-compact-command");
  const sessionScope = await createPresetSession(modules, root, sessionId, "kimi-coding-agent");
  const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
  const context = sessionScope.get(Context);
  let steps = 0;
  const provider = root.get(models.ModelProviderManager).createProviderScope("mock");
  provider.provide(
    (await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, async (ctx) => {
      if (!declaresTools(ctx.request)) return "The compacted summary of the probe task.";
      if (steps++ < 2) {
        ctx.toolCall("Bash", { command: `printf 'step-${String(steps)}'` });
        return "";
      }
      return "Done";
    }),
  );
  const run = async (message: InstanceType<typeof llm.UserMessage>) => {
    const ended = sessionScope.get(chat.ChatControlService).waitForIdle();
    context.pending.push(message);
    await ended;
  };
  try {
    await run(llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Probe" })] }));

    const scripted = provider.get((await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider) as InstanceType<
      typeof mock.ScriptedMockLlmProvider
    >;
    const before = scripted.requests.length;
    await sessionScope.get(kimiCompaction.KimiCompactionService).compact(undefined, { reason: "manual" });
    // Manual compaction summarizes via a tool-free model call without advancing the agent loop.
    expect(scripted.requests.length).toBe(before + 1);

    await run(llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Continue" })] }));
    const last = scripted.requests
      .filter((record) =>
        record.request.messages.some((message) => message.constructor.name === "AddToolMessage"),
      )
      .at(-1)!;
    const texts = last.request.messages.map((message) =>
      message instanceof llm.ContentMessage ? llm.extractText(message.content) : "",
    );
    expect(texts.some((text) => text.startsWith("The conversation so far has been compacted"))).toBe(
      true,
    );
  } finally {
    root.dispose();
  }
});
