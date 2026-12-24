import { expect, it } from "vite-plus/test";
import {
  AgentPreset,
  AgentPresetRegistry,
  sessionPresetField,
  type AgentPresetId,
} from "../../packages/agent-preset/src/index.ts";
import {
  useAgentPresetPrepareHook,
  useAgentPresetSetup,
} from "../../packages/agent-preset/src/setups.ts";
import { brand } from "../../packages/brand/src/index.ts";
import {
  Scope,
  createDescriptor,
  inject,
  trackSetupDependency,
  useServices,
  useSetup,
} from "../../packages/di/src/index.ts";
import { SessionDigestService, SessionDigestStore } from "../../packages/session-digest/src/index.ts";
import { SessionManager, type SessionId } from "../../packages/session-manager/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import { variant } from "../../packages/variants/src/index.ts";
import { WorkspaceCatalog } from "../../packages/workspace-catalog/src/index.ts";

let prepareCount = 0;
let setupCount = 0;

@variant("test:preset-no-spurious-rerun:default")
class CountingPreset extends AgentPreset {
  override readonly name = "Default";
  override readonly description = "Default preset";
  override readonly icon = { src: "" };
  override prepare(): void {
    prepareCount++;
  }
  override setup(): void {
    setupCount++;
  }
}

@variant("test:preset-no-spurious-rerun:alt")
class AltCountingPreset extends AgentPreset {
  override readonly name = "Alt";
  override readonly description = "Alt preset";
  override readonly icon = { src: "" };
  override prepare(): void {
    prepareCount++;
  }
  override setup(): void {
    setupCount++;
  }
}

it("does not rerun preset.prepare() on undraft or unrelated workspace catalog edits", async () => {
  prepareCount = 0;
  setupCount = 0;

  const root = Scope.createRoot({ id: "preset-no-spurious-rerun" });
  try {
    root.setup(() => {
      useServices([
        createDescriptor(SqliteService, { path: ":memory:" }),
        WorkspaceCatalog,
        AgentPresetRegistry,
        SessionDigestStore,
        SessionManager,
      ]);

      const presets = inject(AgentPresetRegistry);
      presets.usePreset(
        CountingPreset.create({
          id: brand<AgentPresetId>("default-preset"),
          name: "Default",
        }),
      );
      presets.usePreset(
        AltCountingPreset.create({
          id: brand<AgentPresetId>("alt-preset"),
          name: "Alt",
        }),
      );

      const sessionManager = inject(SessionManager);
      sessionManager.hooks.setup.use(({ id }, next) => {
        useServices([createDescriptor(SessionDigestService, { id })]);
        next();
      });
      useAgentPresetPrepareHook();
      sessionManager.hooks.setup.use(({ id }, next) => {
        useSetup(() => {
          const info = trackSetupDependency(() => sessionManager.sessions.get(id));
          if (!info || info.draft) return;
          useAgentPresetSetup();
        });
        next();
      });
    });

    await root.ready();

    const workspaces = root.get(WorkspaceCatalog);
    const sessions = root.get(SessionManager);
    const digestStore = root.get(SessionDigestStore);
    const sessionId = brand<SessionId>("draft-1");

    await sessions.create({ id: sessionId, draft: true });
    expect(prepareCount).toBe(1);
    expect(setupCount).toBe(0);

    // Editing an unrelated workspace must not rerun prepare().
    workspaces.host.items.push({
      id: brand("ws-other"),
      name: "Other",
      executors: [],
    });
    expect(prepareCount).toBe(1);

    // Undrafting locks the default preset into digest; resolved preset is unchanged so prepare() must not rerun.
    sessions.undraft(sessionId);
    expect(digestStore.get(sessionId).get(sessionPresetField)?.id).toBe("default-preset");
    expect(prepareCount).toBe(1);
    expect(setupCount).toBe(1);

    // Switching to another preset genuinely changes the resolved preset and reruns prepare() once.
    digestStore
      .get(sessionId)
      .set(sessionPresetField, root.get(AgentPresetRegistry).presets.get(brand<AgentPresetId>("alt-preset"))!);
    expect(prepareCount).toBe(2);
    expect(setupCount).toBe(2);
  } finally {
    root.dispose();
  }
});
