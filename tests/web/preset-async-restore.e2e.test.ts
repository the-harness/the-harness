import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function asSessionId(id: string): SessionId {
  return id as SessionId;
}

function asPresetId(id: string): AgentPresetId {
  return id as AgentPresetId;
}

it("restarts web server cleanly with a persisted non-draft session before async presets load", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "harness-preset-async-restore-"));
  const sessionId = asSessionId("persisted-pi-session");
  stubServerEnv({ HARNESS_DATA_DIR: dataDir, HARNESS_MOCK_LLM: "1" });

  try {
    // Phase 1: create and persist a non-draft session using a built-in preset.
    const modules1 = await createHarnessModules({ isolated: true });
    try {
      const [web, sessionsMod, digestMod, presetMod, scratchMod, sqliteMod] = await Promise.all([
        modules1.load<typeof import("../../apps/web/src/server/scope.ts")>(
          "/apps/web/src/server/scope.ts",
        ),
        modules1.load<typeof import("../../packages/session-manager/src/index.ts")>(
          "/packages/session-manager/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/session-digest/src/index.ts")>(
          "/packages/session-digest/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/agent-preset/src/index.ts")>(
          "/packages/agent-preset/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/scratch-workspace/src/index.ts")>(
          "/packages/scratch-workspace/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
      ]);
      const root = web.createServerScope({ mockLlm: true });
      const db = root.get(sqliteMod.SqliteService);
      try {
        await root.ready();
        const scratch = root.get(scratchMod.ScratchWorkspaceService).ensure();
        const digestStore = root.get(digestMod.SessionDigestStore);
        const sessionManager = root.get(sessionsMod.SessionManager);
        const presetRegistry = root.get(presetMod.AgentPresetRegistry);
        const piPreset = presetRegistry.presets.get(asPresetId("pi-coding-agent"));
        expect(piPreset).toBeDefined();

        digestStore.initSession(sessionId, scratch.id);
        digestStore.get(sessionId).set(presetMod.sessionPresetField, piPreset!);
        await sessionManager.create({ id: sessionId });
        await sessionManager.sessions.get(sessionId)!.scope.ready();
        await db.flush();
      } finally {
        root.dispose();
        await db.close();
      }
    } finally {
      await modules1.close();
    }

    // Phase 2: restart in a fresh module graph so built-in preset variants are not registered yet.
    const modules2 = await createHarnessModules({ isolated: true });
    try {
      const [web, sessionsMod, digestMod, presetMod, modelSelMod, agentLoopMod, sqliteMod] =
        await Promise.all([
          modules2.load<typeof import("../../apps/web/src/server/scope.ts")>(
            "/apps/web/src/server/scope.ts",
          ),
          modules2.load<typeof import("../../packages/session-manager/src/index.ts")>(
            "/packages/session-manager/src/index.ts",
          ),
          modules2.load<typeof import("../../packages/session-digest/src/index.ts")>(
            "/packages/session-digest/src/index.ts",
          ),
          modules2.load<typeof import("../../packages/agent-preset/src/index.ts")>(
            "/packages/agent-preset/src/index.ts",
          ),
          modules2.load<typeof import("../../packages/model-selection/src/index.ts")>(
            "/packages/model-selection/src/index.ts",
          ),
          modules2.load<typeof import("../../packages/agent-loop/src/index.ts")>(
            "/packages/agent-loop/src/index.ts",
          ),
          modules2.load<typeof import("../../packages/sqlite/src/index.ts")>(
            "/packages/sqlite/src/index.ts",
          ),
        ]);
      const root = web.createServerScope({ mockLlm: true });
      const db = root.get(sqliteMod.SqliteService);
      try {
        await root.ready();
        const session = root.get(sessionsMod.SessionManager).sessions.get(sessionId);
        expect(session).toBeDefined();
        await session!.scope.ready();

        const restoredPreset = root
          .get(digestMod.SessionDigestStore)
          .digests.get(sessionId)
          ?.get(presetMod.sessionPresetField);
        expect(restoredPreset?.id).toBe("pi-coding-agent");
        expect(presetMod.AgentPreset.isFallback(restoredPreset!)).toBe(false);
        expect(session!.scope.getOptional(modelSelMod.ModelSelectionService)).toBeDefined();
        expect(session!.scope.getOptional(agentLoopMod.AgentLoop)).toBeDefined();
      } finally {
        root.dispose();
        await db.close();
      }
    } finally {
      await modules2.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 60_000);

it("defers agent setup until an async preset module finishes loading and preparing", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "harness-preset-deferred-"));
  const dbPath = join(dataDir, "harness.db");
  const sessionId = asSessionId("deferred-session");

  try {
    // Seed a persisted non-draft session with a fallback preset variant (no modulePath saved).
    const modules = await createHarnessModules({ isolated: true });
    try {
      const [di, sqliteMod, fsMod, identityMod, sessionsMod, sessionSchemaMod, digestMod, digestSchemaMod, presetMod, moduleLoaderMod, variantsMod, modelSelMod, modelProviderMod, contextMod, linkedTreeMod, agentLoopMod, presetSetups] =
        await Promise.all([
          modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
          modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
          modules.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
          modules.load<typeof import("../../packages/harness-identity/src/index.ts")>("/packages/harness-identity/src/index.ts"),
          modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
          modules.load<typeof import("../../packages/session-manager/src/schema.ts")>("/packages/session-manager/src/schema.ts"),
          modules.load<typeof import("../../packages/session-digest/src/index.ts")>("/packages/session-digest/src/index.ts"),
          modules.load<typeof import("../../packages/session-digest/src/schema.ts")>("/packages/session-digest/src/schema.ts"),
          modules.load<typeof import("../../packages/agent-preset/src/index.ts")>("/packages/agent-preset/src/index.ts"),
          modules.load<typeof import("../../packages/module-loader/src/index.ts")>("/packages/module-loader/src/index.ts"),
          modules.load<typeof import("../../packages/variants/src/index.ts")>("/packages/variants/src/index.ts"),
          modules.load<typeof import("../../packages/model-selection/src/index.ts")>("/packages/model-selection/src/index.ts"),
          modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
          modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts"),
          modules.load<typeof import("../../packages/linked-tree/src/index.ts")>("/packages/linked-tree/src/index.ts"),
          modules.load<typeof import("../../packages/agent-loop/src/index.ts")>("/packages/agent-loop/src/index.ts"),
          modules.load<typeof import("../../packages/agent-preset/src/setups.ts")>("/packages/agent-preset/src/setups.ts"),
        ]);

      const { computed } = await import("reactivity");

      class OverrideModelSelectionService extends modelSelMod.ModelSelectionService {}
      const observedModels: unknown[] = [];

      const seedDb = di.Scope.createRoot({ id: "seed-db" });
      try {
        seedDb.provideAll([di.createDescriptor(sqliteMod.SqliteService, { path: dbPath })]);
        await seedDb.ready();
        const db = seedDb.get(sqliteMod.SqliteService);
        await db.ensureTable(sessionSchemaMod.sessionCatalogTable);
        await db.ensureTable(digestSchemaMod.sessionDigestsTable);
        db.write(
          "INSERT INTO session_catalog (id, parent_id, archived, archived_at, draft) VALUES (?, NULL, 0, NULL, 0)",
          sessionId,
        );
        db.write(
          "INSERT INTO session_digests (id, digest, updated_at) VALUES (?, ?, ?)",
          sessionId,
          JSON.stringify({
            "core:session:preset": {
              $variants: ["core:agent-preset:preset", "test:deferred:async-preset"],
            },
          }),
          Date.now(),
        );
        await db.flush();
        await db.close();
      } finally {
        seedDb.dispose();
      }

      const gate = createDeferred();
      class DeferredModuleLoader extends moduleLoaderMod.ModuleLoaderService {
        override async load<T = unknown>(): Promise<T> {
          await gate.promise;
          @variantsMod.variant("test:deferred:async-preset")
          class DeferredPreset extends presetMod.AgentPreset {
            override get id() {
              return asPresetId("deferred-async-preset");
            }
            override get name() {
              return "Deferred";
            }
            override get description() {
              return "Deferred preset";
            }
            override get icon() {
              return { src: "" };
            }
            override prepare(): void {
              di.useServices([[modelSelMod.ModelSelectionService, OverrideModelSelectionService]]);
            }
            override setup(): void {
              observedModels.push(di.inject(modelSelMod.ModelSelectionService));
            }
          }
          return {
            default: DeferredPreset,
          } as T;
        }
      }

      const root = di.Scope.createRoot({ id: "deferred-root" });
      try {
        root.setup(() => {
          di.useServices([
            di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
            identityMod.HarnessIdentityService,
            linkedTreeMod.LinkedTree,
            modelProviderMod.ModelProviderManager,
            presetMod.AgentPresetRegistry,
            [moduleLoaderMod.ModuleLoaderService, DeferredModuleLoader],
            sessionsMod.SessionManager,
            digestMod.SessionDigestStore,
          ]);
          const harnessId = di.inject(identityMod.HarnessIdentityService).id;
          di.inject(digestMod.SessionDigestStore);
          const sessionManager = di.inject(sessionsMod.SessionManager);
          presetSetups.useAgentPresetModule(
            fsMod.OsFsPath.create({ harnessId, path: "/virtual/deferred-preset.ts" }),
          );
          sessionManager.hooks.setup.use(({ id }, next) => {
            di.useServices([
              di.createDescriptor(digestMod.SessionDigestService, { id }),
              contextMod.Context,
            ]);
            next();
          });
          sessionManager.hooks.setup.use((_input, next) => {
            di.useServices([modelSelMod.ModelSelectionService]);
            next();
          });
          presetSetups.useAgentPresetPrepareHook();
          sessionManager.hooks.setup.use(({ id }, next) => {
            const isActive = computed(() => {
              const info = sessionManager.sessions.get(id);
              return info !== undefined && !info.draft;
            });
            di.useSetup(() => {
              if (!di.trackSetupDependency(() => isActive.value)) return;
              di.useServices([modelInputModule.ModelInput, agentLoopMod.AgentLoop]);
              presetSetups.useAgentPresetSetup();
            });
            next();
          });
        });

        // Wait for SQLite session restoration while the preset module is still gated.
        await expect
          .poll(() => root.get(sessionsMod.SessionManager).sessions.get(sessionId))
          .toBeDefined();
        const sessionScope = root.get(sessionsMod.SessionManager).sessions.get(sessionId)!.scope;
        expect(sessionScope.getOptional(modelSelMod.ModelSelectionService)).toBeUndefined();
        expect(sessionScope.getOptional(agentLoopMod.AgentLoop)).toBeUndefined();
        expect(observedModels).toHaveLength(0);

        gate.resolve();
        await root.ready();
        await sessionScope.ready();

        expect(sessionScope.get(modelSelMod.ModelSelectionService)).toBeInstanceOf(
          OverrideModelSelectionService,
        );
        expect(sessionScope.getOptional(agentLoopMod.AgentLoop)).toBeDefined();
        expect(observedModels).toHaveLength(1);
        expect(observedModels[0]).toBeInstanceOf(OverrideModelSelectionService);
      } finally {
        const db = root.get(sqliteMod.SqliteService);
        root.dispose();
        await db.close();
      }
    } finally {
      await modules.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 30_000);
