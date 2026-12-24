import { describe, expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

describe("draft session preset switching", () => {
  it("switches rapidly across all 4 presets without watcher errors", async () => {
    const modules = await createHarnessModules();
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    vi.stubEnv("HARNESS_MOCK_LLM", "1");
    const warnings: unknown[][] = [];
    const errors: unknown[][] = [];
    const origWarn = console.warn;
    const origError = console.error;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
      origWarn(...args);
    };
    console.error = (...args: unknown[]) => {
      errors.push(args);
      origError(...args);
    };

    try {
      const [web, sessionsMod, digestMod, presetMod, scratchMod, kimiPlanMod] = await Promise.all([
        modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
          "/apps/web/src/server/scope.ts",
        ),
        modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
          "/packages/session-manager/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
          "/packages/session-digest/src/index.ts",
        ),
        modules.load<typeof import("../../packages/agent-preset/src/index.ts")>(
          "/packages/agent-preset/src/index.ts",
        ),
        modules.load<typeof import("../../packages/scratch-workspace/src/index.ts")>(
          "/packages/scratch-workspace/src/index.ts",
        ),
        modules.load<typeof import("../../packages/kimi-plan/src/index.ts")>(
          "/packages/kimi-plan/src/index.ts",
        ),
      ]);

      const { ModelSelectionService } = await modules.load<
        typeof import("../../packages/model-selection/src/index.ts")
      >("/packages/model-selection/src/index.ts");
      const root = web.createServerScope({ mockLlm: true });
      try {
        await root.ready();
        const scratch = root.get(scratchMod.ScratchWorkspaceService).ensure();
        const digestStore = root.get(digestMod.SessionDigestStore);
        const sessionManager = root.get(sessionsMod.SessionManager);
        const presetRegistry = root.get(presetMod.AgentPresetRegistry);
        const presets = [...presetRegistry.presets.values()];
        expect(presets.length).toBeGreaterThanOrEqual(4);

        const id = "draft-preset-switch" as any;
        digestStore.initSession(id, scratch.id);
        await sessionManager.create({ id, draft: true });
        const sessionScope = sessionManager.sessions.get(id)!.scope;
        await sessionScope.ready();
        const digest = sessionScope.get(digestMod.SessionDigestService);
        const selection = sessionScope.get(ModelSelectionService);

        for (let round = 0; round < 2; round++) {
          for (const preset of presets) {
            digest.set(presetMod.sessionPresetField, preset);
            await Promise.resolve();
          }
        }
        await sessionScope.ready();
        await new Promise((r) => setTimeout(r, 100));

        expect(sessionScope.get(ModelSelectionService)).toBe(selection);
        expect(warnings).toEqual([]);
        expect(errors).toEqual([]);

        // Undrafting on kimi-coding-agent provides KimiPlanService cleanly.
        digest.set(presetMod.sessionPresetField, presetRegistry.presets.get("kimi-coding-agent" as any)!);
        await sessionManager.undraft(id);
        await sessionScope.ready();
        expect(sessionScope.get(ModelSelectionService)).toBe(selection);
        expect(sessionScope.getOptional(kimiPlanMod.KimiPlanService)).toBeDefined();
        expect(warnings).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        root.dispose();
      }
    } finally {
      console.warn = origWarn;
      console.error = origError;
      vi.unstubAllEnvs();
      await modules.close();
    }
  }, 30_000);
});
