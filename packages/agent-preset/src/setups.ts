import { useAccessGuard } from "@harness/access";
import { brand } from "@harness/brand";
import { ConfigStoreService } from "@harness/config";
import {
  defineSetup,
  inject,
  onServiceInit,
  optionalInject,
  trackSetupDependency,
  useSetup,
} from "@harness/di";
import type { FsPath } from "@harness/fs";
import { ModuleLoaderService } from "@harness/module-loader";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import { SessionDraftService } from "@harness/session-draft";
import type { SessionId } from "@harness/session-manager/types";
import { SessionRuntimeManager } from "@harness/session-runtime";
import {
  SessionControlCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { computed, shallowRef } from "reactivity";
import { DEFAULT_AGENT_PRESET_ID, DefaultAgentPresetField } from "./config.ts";
import {
  AgentPresetRpcContract,
  AgentPresetSessionStateSyncContract,
  AgentPresetStateSyncContract,
} from "./contract.ts";
import { AgentPreset, AgentPresetRegistry, loadAgentPresetModule, toChatPreset } from "./index.ts";
import { sessionModelIdField } from "@harness/model-selection/types";
import { sessionPresetField, type AgentPresetId, type ChatPreset } from "./types.ts";

function resolvePreset(
  digestStore: SessionDigestStore | undefined,
  workspaces: WorkspaceCatalog | undefined,
  presets: AgentPresetRegistry,
  configStore: ConfigStoreService | undefined,
  sessionId: SessionId,
): AgentPreset | undefined {
  const digest = digestStore?.digests.get(sessionId);
  const saved = digest?.get(sessionPresetField);
  if (saved !== undefined) {
    if (AgentPreset.isFallback(saved)) return saved;
    return presets.presets.get(saved.id) ?? saved;
  }
  const workspaceId = digest?.get(sessionWorkspaceIdField);
  const workspace = workspaces?.resolveBinding(workspaceId);
  if (workspaceId !== undefined && workspaces && !workspace) return undefined;
  const defaultPresetId = workspace?.defaultPresetId;
  if (defaultPresetId !== undefined) {
    return presets.presets.get(brand<AgentPresetId>(defaultPresetId));
  }
  const globalDefault = configStore?.bucket("ui").get(DefaultAgentPresetField.name);
  if (typeof globalDefault === "string") {
    const preset = presets.presets.get(brand<AgentPresetId>(globalDefault));
    if (preset !== undefined) return preset;
  }
  const builtinDefault = presets.presets.get(DEFAULT_AGENT_PRESET_ID);
  if (builtinDefault !== undefined) return builtinDefault;
  const fallbackId = presets.defaultId.value;
  return fallbackId !== undefined ? presets.presets.get(fallbackId) : undefined;
}

export const useAgentPresetModule = defineSetup((path: FsPath) => {
  const loader = inject(ModuleLoaderService);
  const registry = inject(AgentPresetRegistry);
  const loaded = shallowRef<AgentPreset | undefined>(undefined);
  onServiceInit(async () => {
    loaded.value = await loadAgentPresetModule(loader, path);
  });
  useSetup(() => {
    const preset = trackSetupDependency(() => loaded.value);
    if (preset) registry.usePreset(preset);
  });
});

export const useAgentPresetStateSyncHandlers = defineSetup(() => {
  const presets = inject(AgentPresetRegistry);
  const presetsHost = new SyncedValueHost<readonly ChatPreset[]>(
    computed(() => [...presets.presets.values()].map(toChatPreset)),
  );
  useAccessGuard(AgentPresetStateSyncContract.endpoints.presets.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(AgentPresetStateSyncContract, {
    presets: () => presetsHost,
  });
});

export const useAgentPresetSessionSetupHook = defineSetup(() => {
  const presets = inject(AgentPresetRegistry);
  const digestStore = optionalInject(SessionDigestStore);
  const workspaces = optionalInject(WorkspaceCatalog);
  const configStore = optionalInject(ConfigStoreService);
  const drafts = optionalInject(SessionDraftService);
  const runtimes = inject(SessionRuntimeManager);
  runtimes.hooks.setup.use(({ id }, next) => {
    useSetup(() => {
      const digest = inject(SessionDigestService);
      const selectedPresetHost = new SyncedValueHost<ChatPreset | null>(
        computed(() => {
          const active = resolvePreset(digestStore, workspaces, presets, configStore, id);
          if (active === undefined || active.id === undefined) return null;
          return toChatPreset(active);
        }),
      );
      useAccessGuard(
        AgentPresetSessionStateSyncContract.endpoints.selectedPreset.readRoute,
        (a) => a.can(SessionReadCapability.create()),
      );
      inject(StateSyncServerService).useHandlers(AgentPresetSessionStateSyncContract, {
        selectedPreset: () => selectedPresetHost,
      });
      useAccessGuard(AgentPresetRpcContract.endpoints.select.route, (a) =>
        a.can(SessionControlCapability.create()),
      );
      inject(RpcServerService).useHandlers(AgentPresetRpcContract, {
        select: ({ presetId }) => {
          if (!drafts?.isDraft(id)) return;
          const preset = presets.presets.get(presetId);
          if (preset) {
            digest.set(sessionPresetField, preset);
            // The stored model belongs to the previous preset; the new one picks its default.
            digest.delete(sessionModelIdField);
          }
        },
      });
    });
    next();
  });
});

function ensurePresetLoaded(
  preset: AgentPreset | undefined,
  loader: ModuleLoaderService | undefined,
): void {
  const modulePath = preset?.modulePath;
  if (!modulePath || !loader) return;
  onServiceInit(async () => {
    try {
      await loader.load(modulePath);
    } catch (error) {
      console.warn(`Failed to load persisted preset module '${modulePath.display}':`, error);
    }
  });
}

// Prepares the session's preset in every session, drafts included.
export const useAgentPresetPrepareHook = defineSetup(
  () => {
    const presets = inject(AgentPresetRegistry);
    const digestStore = optionalInject(SessionDigestStore);
    const workspaces = optionalInject(WorkspaceCatalog);
    const configStore = optionalInject(ConfigStoreService);
    const loader = optionalInject(ModuleLoaderService);
    inject(SessionRuntimeManager).hooks.setup.use(({ id }, next) => {
      const resolvedPreset = computed(() =>
        resolvePreset(digestStore, workspaces, presets, configStore, id),
      );
      const isFallback = computed(() => {
        const preset = resolvedPreset.value;
        return preset !== undefined && AgentPreset.isFallback(preset);
      });
      useSetup(() => {
        if (trackSetupDependency(() => isFallback.value)) {
          ensurePresetLoaded(resolvedPreset.value, loader);
          return;
        }
        useSetup(() => {
          const preset = trackSetupDependency(() => resolvedPreset.value);
          preset?.prepare();
        });
        next();
      });
    });
  },
);

// Locks the resolved preset into the session digest and sets it up for the session's agent.
export const useAgentPresetSetup = defineSetup(() => {
  const digest = inject(SessionDigestService);
  const presets = inject(AgentPresetRegistry);
  const digestStore = optionalInject(SessionDigestStore);
  const workspaces = optionalInject(WorkspaceCatalog);
  const configStore = optionalInject(ConfigStoreService);
  const loader = optionalInject(ModuleLoaderService);
  const resolved = resolvePreset(digestStore, workspaces, presets, configStore, digest.id);
  if (resolved !== undefined && digest.get(sessionPresetField)?.id !== resolved.id) {
    digest.set(sessionPresetField, resolved);
  }
  useSetup(() => {
    const preset = trackSetupDependency(() =>
      resolvePreset(digestStore, workspaces, presets, configStore, digest.id),
    );
    if (trackSetupDependency(() => preset !== undefined && AgentPreset.isFallback(preset))) {
      ensurePresetLoaded(preset, loader);
      return;
    }
    preset?.setup();
  });
});

// Sets up the session's preset once the session is active (non-draft) and its workspace binding is ready.
export const useAgentPresetSetupHook = defineSetup(() => {
  const digestStore = optionalInject(SessionDigestStore);
  const workspaces = optionalInject(WorkspaceCatalog);
  const drafts = optionalInject(SessionDraftService);
  const runtimes = inject(SessionRuntimeManager);
  runtimes.hooks.setup.use(({ id }, next) => {
    const isAgentReady = computed(() => {
      if (drafts?.isDraft(id)) return false;
      const workspaceId = digestStore?.digests.get(id)?.get(sessionWorkspaceIdField);
      return workspaceId === undefined || workspaces?.resolveBinding(workspaceId) !== undefined;
    });
    useSetup(() => {
      if (!trackSetupDependency(() => isAgentReady.value)) return;
      useAgentPresetSetup();
    });
    next();
  });
});
