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
  const [sessions, presetMod, modelTypes, digestMod] = await Promise.all([
    modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
      "/packages/session-manager/src/index.ts",
    ),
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
  const manager = root.get(sessions.SessionManager);
  await manager.create({ id, draft: true });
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

it("shrinks the summarization request when it overflows", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "0");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  const [web, chat, di, llm, models, mock, sessions] = await Promise.all([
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
  ]);
  const root = web.createServerScope();
  const sessionId = brand<SessionId>("kimi-compaction-overflow");
  const sessionScope = await createPresetSession(modules, root, sessionId, "kimi-coding-agent");
  const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
  let steps = 0;
  let compactionRequests = 0;
  let firstCompactionSize = 0;
  let secondCompactionSize = 0;
  const provider = root.get(models.ModelProviderManager).createProviderScope("mock");
  provider.provide(
    (await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, {
      defaultContextWindow: 2_000,
      handler: (ctx) => {
      const instruction = ctx.request.messages.at(-1);
      const isCompaction =
        instruction !== undefined &&
        instruction instanceof llm.ContentMessage &&
        llm.extractText(instruction.content).startsWith("You are about to run out of context");
      if (isCompaction) {
        compactionRequests += 1;
        const size = ctx.request.messages.length;
        if (compactionRequests === 2) {
          firstCompactionSize = size;
          ctx.fail("prompt is too long: context window exceeded");
        }
        if (compactionRequests === 3) secondCompactionSize = size;
        return "The compacted summary after shrinking.";
      }
      if (!declaresTools(ctx.request)) return "Summary of the probe task.";
      if (steps++ < 8) {
        ctx.toolCall("Bash", { command: `printf 'step-${String(steps)}'` });
        return "";
      }
      return "Done";
      },
    }),
  );
  try {
    const ended = sessionScope.get(chat.ChatControlService).waitForIdle();
    sessionScope.get(Context).pending.push(
      llm.UserMessage.create({
        content: [llm.TextBlock.create({ text: `Probe compaction overflow ${"beta ".repeat(20_000)}` })],
      }),
    );
    await ended;
    // Threshold compaction is started from a hook after the step and is not awaited by the run.
    await vi.waitFor(() => expect(compactionRequests).toBeGreaterThan(1), { timeout: 5_000 });
    expect(secondCompactionSize).toBeGreaterThan(1);
    expect(secondCompactionSize).toBeLessThan(firstCompactionSize);
  } finally {
    root.dispose();
  }
});
