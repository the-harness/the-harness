import { expect, it } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as acpPreset from "../../packages/acp-coding-agent/src/preset.ts";
import * as presets from "../../packages/agent-preset/src/index.ts";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import { brand } from "../../packages/brand/src/index.ts";
import * as configuredAcp from "../../packages/configured-acp-agents/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as mockLlm from "../../packages/mock-llm/src/index.ts";
import * as modelProvider from "../../packages/model-provider/src/index.ts";
import * as modelSelection from "../../packages/model-selection/src/index.ts";
import * as digest from "../../packages/session-digest/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as transport from "../../packages/transport/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

function readModelIds(msg: unknown): string[] {
  const payload = msg as {
    type: "snapshot" | "frame";
    snapshot?: { value: ReadonlyArray<{ id: string }> };
    frame?: { value: ReadonlyArray<{ id: string }> };
  };
  const models = payload.type === "snapshot" ? payload.snapshot!.value : payload.frame!.value;
  return models.map((model) => model.id);
}

it("switches a draft session between dsh and an ACP preset without rerunning session setup", async () => {
  stubServerEnv();

  const scope = web.createServerScope();
  const streamAc = new AbortController();
  const origPrepare = acpPreset.AcpAgentPreset.prototype.prepare;
  let prepareCalls = 0;
  let sessionSetupCalls = 0;

  acpPreset.AcpAgentPreset.prototype.prepare = function (this: acpPreset.AcpAgentPreset) {
    prepareCalls++;
    return origPrepare.call(this);
  };

  try {
    await scope.ready();
    scope
      .get(modelProvider.ModelProviderManager)
      .createProviderScope()
      .provide(
        modelProvider.ModelProvider,
        di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
          models: [{ id: "default-model" }],
          handler: async (ctx) => {
            ctx.text("ok");
            await ctx.flush();
          },
        }),
      );

    scope.get(configuredAcp.ConfiguredAcpAgents).save({
      id: brand<AgentPresetId>("antigravity"),
      name: "Antigravity",
      description: "Test ACP agent",
      command: "nonexistent-agy-binary",
      args: ["acp"],
      permissionMode: "auto",
    });

    const sessionManager = scope.get(sessions.SessionManager);
    const digestStore = scope.get(digest.SessionDigestStore);
    const sessionId = brand<SessionId>("draft-acp-switch");
    scope.run(() => {
      sessionManager.hooks.setup.use(({ id }, next) => {
        if (id === sessionId) sessionSetupCalls++;
        next();
      });
    });

    await sessionManager.create({ id: sessionId, draft: true });

    const sessionScope = sessionManager.sessions.get(sessionId)!.scope;
    const initialSelection = sessionScope.get(modelSelection.ModelSelectionService);
    const rpc = serverCalls(scope.get(transport.ServerTransport), ownerMeta());
    const modelsIt = rpc
      .handleStream("state-sync:modelSelection.models", [sessionId], undefined, streamAc.signal)
      [Symbol.asyncIterator]();

    const initial = await modelsIt.next();
    expect(initial.done).toBe(false);
    expect(readModelIds(initial.value)).toEqual(["default-model"]);
    const baselineSetupCalls = sessionSetupCalls;

    await rpc.handleCall("agentPreset.select", [sessionId], { presetId: "antigravity" });
    const afterAcp = await modelsIt.next();
    expect(afterAcp.done).toBe(false);
    expect(digestStore.get(sessionId).get(presets.sessionPresetField)?.id).toBe("antigravity");
    expect(readModelIds(afterAcp.value)).toEqual(["acp:agent-managed"]);
    const acpSelection = sessionScope.get(modelSelection.ModelSelectionService);
    expect(acpSelection).not.toBe(initialSelection);
    const firstAcpModelScope = acpSelection.modelScope;
    expect(firstAcpModelScope).toBeDefined();
    expect(sessionSetupCalls).toBe(baselineSetupCalls);
    expect(prepareCalls).toBe(1);

    await rpc.handleCall("agentPreset.select", [sessionId], { presetId: "dsh" });
    const afterDsh = await modelsIt.next();
    expect(afterDsh.done).toBe(false);
    expect(digestStore.get(sessionId).get(presets.sessionPresetField)?.id).toBe("dsh");
    expect(readModelIds(afterDsh.value)).toEqual(["default-model"]);
    expect(sessionScope.get(modelSelection.ModelSelectionService).constructor).toBe(
      modelSelection.ModelSelectionService,
    );
    expect(firstAcpModelScope?.isDisposed).toBe(true);
    expect(sessionSetupCalls).toBe(baselineSetupCalls);
    expect(prepareCalls).toBe(1);

    await rpc.handleCall("agentPreset.select", [sessionId], { presetId: "antigravity" });
    const afterAcpAgain = await modelsIt.next();
    expect(afterAcpAgain.done).toBe(false);
    expect(readModelIds(afterAcpAgain.value)).toEqual(["acp:agent-managed"]);
    const secondAcpModelScope = sessionScope.get(modelSelection.ModelSelectionService).modelScope;
    expect(secondAcpModelScope).toBeDefined();
    expect(secondAcpModelScope?.isDisposed).toBe(false);
    expect(sessionSetupCalls).toBe(baselineSetupCalls);
    expect(prepareCalls).toBe(2);
  } finally {
    acpPreset.AcpAgentPreset.prototype.prepare = origPrepare;
    streamAc.abort();
    scope.dispose();
  }
});
