import { brand } from "@harness/brand";
import type { ModelProviderId } from "@harness/model";
import type { SessionId } from "@harness/session-manager/types";
import { expect, it, vi } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as agentMod from "../../packages/agent-loop/src/index.ts";
import * as contextMod from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as modelProvider from "../../packages/model-provider/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as sidechatMod from "../../packages/sidechat/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
it("does not uncommit or auto-run when creating a sidechat during an in-flight parent step", { timeout: 30_000 }, async () => {
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  try {

    const gate = new mock.MockGate();
    const calls: string[] = [];
    const root = web.createServerScope();
    await root.ready();
    const database = root.get(sqlite.SqliteService);
    try {
      const provider = root.get(modelProvider.ModelProviderManager).createProviderScope(brand<ModelProviderId>("mock"));
      provider.provide(
        modelProvider.ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, async (ctx) => {
          calls.push(String(ctx.callIndex));
          ctx.text("streaming");
          await ctx.flush();
          await gate.wait(ctx.signal);
          return "done";
        }),
      );

      const manager = root.get(sessions.SessionManager);
      const sourceId = await manager.create();
      const sourceScope = manager.sessions.get(sourceId)!.scope;
      await sourceScope.ready();
      const sourceContext = sourceScope.get(contextMod.Context);
      sourceContext.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello" })] }),
      );

      await gate.arrived;
      expect(calls).toHaveLength(1);
      expect(sourceScope.get(agentMod.AgentLoop).isRunning.value).toBe(true);

      const sidechatId: SessionId = await sourceScope.get(sidechatMod.SidechatService).create();
      const sidechatScope = manager.sessions.get(sidechatId)!.scope;
      await sidechatScope.ready();

      // Let reactive watchers flush so any accidental auto-run would fire.
      await new Promise((resolve) => setTimeout(resolve, 50));

      const sidechatContext = sidechatScope.get(contextMod.Context);
      const sidechatLoop = sidechatScope.get(agentMod.AgentLoop);
      expect(sidechatContext.pending).toHaveLength(0);
      expect(sidechatLoop.shouldSend()).toBe(false);
      expect(sidechatLoop.isRunning.value).toBe(false);
      expect(calls).toHaveLength(1);

      gate.release();
      await vi.waitFor(() => {
        expect(sourceScope.get(agentMod.AgentLoop).isRunning.value).toBe(false);
      });
      expect(calls).toHaveLength(1);
    } finally {
      gate.release();
      await database.close().catch(() => {});
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
