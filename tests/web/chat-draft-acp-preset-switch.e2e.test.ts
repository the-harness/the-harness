import { expect, it, vi } from "vite-plus/test";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createOwnerMeta } from "../helpers/access.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";

type WebScopeModule = typeof import("../../apps/web/src/server/scope.ts");
type BrandModule = typeof import("../../packages/brand/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type ModelSelectionModule = typeof import("../../packages/model-selection/src/index.ts");
type SessionsModule = typeof import("../../packages/session-manager/src/index.ts");
type DigestModule = typeof import("../../packages/session-digest/src/index.ts");
type PresetsModule = typeof import("../../packages/agent-preset/src/index.ts");
type ConfiguredAcpModule = typeof import("../../packages/configured-acp-agents/src/index.ts");
type AcpPresetModule = typeof import("../../packages/acp-coding-agent/src/preset.ts");
type TransportModule = typeof import("../../packages/transport/src/index.ts");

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
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);

  const [
    web,
    brandMod,
    di,
    modelProvider,
    mockLlm,
    modelSelection,
    sessions,
    digest,
    presets,
    configuredAcp,
    acpPreset,
    transport,
  ] = await Promise.all([
    modules.load<WebScopeModule>("/apps/web/src/server/scope.ts"),
    modules.load<BrandModule>("/packages/brand/src/index.ts"),
    modules.load<DiModule>("/packages/di/src/index.ts"),
    modules.load<ModelProviderModule>("/packages/model-provider/src/index.ts"),
    modules.load<MockLlmModule>("/packages/mock-llm/src/index.ts"),
    modules.load<ModelSelectionModule>("/packages/model-selection/src/index.ts"),
    modules.load<SessionsModule>("/packages/session-manager/src/index.ts"),
    modules.load<DigestModule>("/packages/session-digest/src/index.ts"),
    modules.load<PresetsModule>("/packages/agent-preset/src/index.ts"),
    modules.load<ConfiguredAcpModule>("/packages/configured-acp-agents/src/index.ts"),
    modules.load<AcpPresetModule>("/packages/acp-coding-agent/src/preset.ts"),
    modules.load<TransportModule>("/packages/transport/src/index.ts"),
  ]);

  const { brand } = brandMod;
  const scope = web.createServerScope();
  const streamAc = new AbortController();
  const origPrepare = acpPreset.AcpAgentPreset.prototype.prepare;
  let prepareCalls = 0;
  let sessionSetupCalls = 0;

  acpPreset.AcpAgentPreset.prototype.prepare = function (
    this: InstanceType<AcpPresetModule["AcpAgentPreset"]>,
  ) {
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
    const rpc = serverCalls(scope.get(transport.ServerTransport), await createOwnerMeta(modules));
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
    vi.unstubAllEnvs();
    await modules.close();
  }
});
