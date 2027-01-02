import { describe, expect, it } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as presetMod from "../../packages/agent-preset/src/index.ts";
import * as kimiPlanMod from "../../packages/kimi-plan/src/index.ts";
import { ModelSelectionService } from "../../packages/model-selection/src/index.ts";
import * as scratchMod from "../../packages/scratch-workspace/src/index.ts";
import * as digestMod from "../../packages/session-digest/src/index.ts";
import * as sessionsMod from "../../packages/session-manager/src/index.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

describe("draft session preset switching", () => {
  it("switches rapidly across all 4 presets without watcher errors", async () => {
    stubServerEnv({ HARNESS_MOCK_LLM: "1" });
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
      console.warn = origWarn;
      console.error = origError;
    }
  }, 30_000);
});
