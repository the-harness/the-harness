import { brand } from "@harness/brand";
import { defineSetup, inject, optionalInject, trackSetupDependency, useSetup } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { computed } from "reactivity";
import { AgentPresetRpcContract, AgentPresetStateSyncContract } from "./contract.ts";
import { AgentPresetRegistry, toChatPreset } from "./index.ts";
import { sessionPresetIdField, type AgentPresetId, type ChatPreset } from "./types.ts";

function resolvePresetId(
  digestStore: SessionDigestStore | undefined,
  workspaces: WorkspaceCatalog | undefined,
  presets: AgentPresetRegistry,
  sessionId: SessionId,
): AgentPresetId | undefined {
  const digest = digestStore?.digests.get(sessionId);
  const presetId = digest?.get(sessionPresetIdField);
  if (presetId !== undefined) return presetId;
  const workspaceId = digest?.get(sessionWorkspaceIdField);
  const workspace = workspaces?.resolveBinding(workspaceId);
  if (workspaceId !== undefined && workspaces && !workspace) return undefined;
  const defaultPresetId = workspace?.defaultPresetId;
  return defaultPresetId !== undefined ? brand<AgentPresetId>(defaultPresetId) : presets.defaultId.value;
}

export const useAgentPresetStateSyncHandlers = defineSetup(() => {
  const presets = inject(AgentPresetRegistry);
  const presetsHost = new SyncedValueHost<readonly ChatPreset[]>(
    computed(() => [...presets.presets.values()].map(toChatPreset)),
  );
  inject(StateSyncServerService).useHandlers(AgentPresetStateSyncContract, {
    presets: () => presetsHost,
  });
});

export const useAgentPresetSessionSetupHook = defineSetup(() => {
  const presets = inject(AgentPresetRegistry);
  const presetsHost = new SyncedValueHost<readonly ChatPreset[]>(
    computed(() => [...presets.presets.values()].map(toChatPreset)),
  );
  inject(SessionManager).hooks.setup.use(({ id }, next) => {
    const sessionManager = inject(SessionManager);
    const digest = inject(SessionDigestService);
    inject(StateSyncServerService).useHandlers(AgentPresetStateSyncContract, {
      presets: () => presetsHost,
    });
    inject(RpcServerService).useHandlers(AgentPresetRpcContract, {
      select: ({ presetId }) => {
        if (sessionManager.sessions.get(id)?.draft !== true) return;
        digest.set(sessionPresetIdField, presetId);
      },
    });
    next();
  });
});

// Prepares the session's preset in every session, drafts included.
export const useAgentPresetPrepareHook = defineSetup(() => {
  const digestStore = optionalInject(SessionDigestStore);
  const workspaces = optionalInject(WorkspaceCatalog);
  inject(SessionManager).hooks.setup.use(({ id }, next) => {
    useSetup(() => {
      const presets = inject(AgentPresetRegistry);
      trackSetupDependency(() => {
        const presetId = resolvePresetId(digestStore, workspaces, presets, id);
        return presetId !== undefined ? presets.presets.get(presetId) : undefined;
      })?.prepare();
    });
    next();
  });
});

// Locks the resolved preset into the session digest and sets it up for the session's agent.
export const useAgentPresetSetup = defineSetup(() => {
  const digest = inject(SessionDigestService);
  const presets = inject(AgentPresetRegistry);
  const digestStore = optionalInject(SessionDigestStore);
  const workspaces = optionalInject(WorkspaceCatalog);
  const resolved = resolvePresetId(digestStore, workspaces, presets, digest.id);
  if (resolved !== undefined && digest.get(sessionPresetIdField) !== resolved) {
    digest.set(sessionPresetIdField, resolved);
  }
  trackSetupDependency(() => {
    const presetId = digest.get(sessionPresetIdField);
    return presetId !== undefined ? presets.presets.get(presetId) : undefined;
  })?.setup();
});
