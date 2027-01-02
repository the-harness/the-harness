import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("boots web session when preset is initially unresolved and registers builtin skills once preset resolves", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "harness-deferred-builtin-skills-"));
  const sessionId = "deferred-builtin-skills-session" as SessionId;
  stubServerEnv({ HARNESS_DATA_DIR: dataDir, HARNESS_MOCK_LLM: "1" });

  try {
    const modules = await createHarnessModules({ isolated: true });
    try {
      const [web, sessionsMod, runtimeMod, digestMod, presetMod, scratchMod, sqliteMod, builtinSkillsMod] =
        await Promise.all([
          modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
            "/apps/web/src/server/scope.ts",
          ),
          modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
            "/packages/session-manager/src/index.ts",
          ),
          modules.load<typeof import("../../packages/session-runtime/src/index.ts")>(
            "/packages/session-runtime/src/index.ts",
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
          modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
            "/packages/sqlite/src/index.ts",
          ),
          modules.load<typeof import("../../packages/builtin-skills/src/index.ts")>(
            "/packages/builtin-skills/src/index.ts",
          ),
        ]);

      const root = web.createServerScope({ mockLlm: true });
      const db = root.get(sqliteMod.SqliteService);
      try {
        await root.ready();
        const scratch = root.get(scratchMod.ScratchWorkspaceService).ensure();
        const digestStore = root.get(digestMod.SessionDigestStore);
        const sessionManager = root.get(sessionsMod.SessionManager);
        const runtimeManager = root.get(runtimeMod.SessionRuntimeManager);
        const presetRegistry = root.get(presetMod.AgentPresetRegistry);

        const theAgentPreset = presetRegistry.presets.get("the-agent-preset" as AgentPresetId);
        expect(theAgentPreset).toBeDefined();

        // Simulate unresolved preset (e.g. before presets finish loading)
        const savedPresets = [...presetRegistry.presets.entries()];
        presetRegistry.presets.clear();

        await sessionManager.create({ id: sessionId });
        using lease = await runtimeManager.acquire(sessionId);
        const initialSkills = lease.scope.get(builtinSkillsMod.BuiltinSkillsService).listNames();
        expect(initialSkills).toEqual(
          expect.arrayContaining(["harness-assembly", "visualize", "automation"]),
        );
        expect(initialSkills).not.toContain("harness-source");

        // Restore presets and bind workspace & preset; reactive setup should provide BuiltinSkillsService and register skills
        root.run(() => {
          for (const [id, preset] of savedPresets) {
            presetRegistry.presets.set(id, preset);
          }
        });
        digestStore.initSession(sessionId, scratch.id);
        digestStore.get(sessionId).set(presetMod.sessionPresetField, theAgentPreset!);
        await lease.scope.ready();

        const builtinSkills = lease.scope.get(builtinSkillsMod.BuiltinSkillsService);
        expect(builtinSkills.listNames()).toEqual(
          expect.arrayContaining(["harness-assembly", "visualize", "automation", "harness-source"]),
        );
      } finally {
        root.dispose();
        db.close();
      }
    } finally {
      await modules.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 30_000);
