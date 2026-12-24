import { useAccessGuard } from "@harness/access";
import { brand } from "@harness/brand";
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
import { SessionManager, type SessionId } from "@harness/session-manager";
import {
  SessionControlCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { computed, shallowRef } from "reactivity";
import { AgentPresetRpcContract, AgentPresetStateSyncContract } from "./contract.ts";
import { AgentPreset, AgentPresetRegistry, toChatPreset } from "./index.ts";
import { sessionPresetField, type AgentPresetId, type ChatPreset } from "./types.ts";

function resolvePreset(
  digestStore: SessionDigestStore | undefined,
  workspaces: WorkspaceCatalog | undefined,
  presets: AgentPresetRegistry,
  sessionId: SessionId,
): AgentPreset | undefined {
  const digest = digestStore?.digests.get(sessionId);
  const saved = digest?.get(sessionPresetField);
  if (saved !== undefined) {
    return presets.presets.get(saved.id) ?? saved;
  }
  const workspaceId = digest?.get(sessionWorkspaceIdField);
  const workspace = workspaces?.resolveBinding(workspaceId);
  if (workspaceId !== undefined && workspaces && !workspace) return undefined;
  const defaultPresetId = workspace?.defaultPresetId;
  const presetId =
    defaultPresetId !== undefined ? brand<AgentPresetId>(defaultPresetId) : presets.defaultId.value;
  return presetId !== undefined ? presets.presets.get(presetId) : undefined;
}

export const useAgentPresetModule = defineSetup((path: FsPath) => {
  const loader = inject(ModuleLoaderService);
  const registry = inject(AgentPresetRegistry);
  const loaded = shallowRef<AgentPreset | undefined>(undefined);
  onServiceInit(async () => {
    const mod = await loader.load<{ readonly default?: unknown }>(path);
    if (!(mod?.default instanceof AgentPreset)) {
      throw new Error(`Preset module '${path.display}' must default-export an AgentPreset instance.`);
    }
    loaded.value = Object.assign(mod.default, { modulePath: path });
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
  const sessionManager = inject(SessionManager);
  sessionManager.hooks.setup.use(({ id }, next) => {
    useSetup(() => {
      const digest = inject(SessionDigestService);
      const sessionPresetsHost = new SyncedValueHost<readonly ChatPreset[]>(
        computed(() => {
          const list = [...presets.presets.values()].map(toChatPreset);
          const active = resolvePreset(digestStore, workspaces, presets, id);
          if (
            active !== undefined &&
            !AgentPreset.isFallback(active) &&
            !list.some((item) => item.id === active.id)
          ) {
            list.push(toChatPreset(active));
          }
          return list;
        }),
      );
      useAccessGuard(AgentPresetStateSyncContract.endpoints.presets.readRoute, (a) =>
        a.can(SessionReadCapability.create()),
      );
      inject(StateSyncServerService).useHandlers(AgentPresetStateSyncContract, {
        presets: () => sessionPresetsHost,
      });
      useAccessGuard(AgentPresetRpcContract.endpoints.select.route, (a) =>
        a.can(SessionControlCapability.create()),
      );
      inject(RpcServerService).useHandlers(AgentPresetRpcContract, {
        select: ({ presetId }) => {
          if (sessionManager.sessions.get(id)?.draft !== true) return;
          const preset = presets.presets.get(presetId);
          if (preset) digest.set(sessionPresetField, preset);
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
    await loader.load(modulePath);
  });
}

// Prepares the session's preset in every session, drafts included.
export const useAgentPresetPrepareHook = defineSetup(
  (before?: (preset: AgentPreset | undefined) => void) => {
    const presets = inject(AgentPresetRegistry);
    const digestStore = optionalInject(SessionDigestStore);
    const workspaces = optionalInject(WorkspaceCatalog);
    const loader = optionalInject(ModuleLoaderService);
    inject(SessionManager).hooks.setup.use(({ id }, next) => {
      const resolvedPreset = computed(() => resolvePreset(digestStore, workspaces, presets, id));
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
          before?.(preset);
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
  const loader = optionalInject(ModuleLoaderService);
  const resolved = resolvePreset(digestStore, workspaces, presets, digest.id);
  if (resolved !== undefined && digest.get(sessionPresetField)?.id !== resolved.id) {
    digest.set(sessionPresetField, resolved);
  }
  useSetup(() => {
    const preset = trackSetupDependency(() =>
      resolvePreset(digestStore, workspaces, presets, digest.id),
    );
    if (trackSetupDependency(() => preset !== undefined && AgentPreset.isFallback(preset))) {
      ensurePresetLoaded(preset, loader);
      return;
    }
    preset?.setup();
  });
});
