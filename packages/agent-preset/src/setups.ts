import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestService } from "@harness/session-digest";
import { SessionManager } from "@harness/session-manager";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed } from "reactivity";
import { AgentPresetRpcContract, AgentPresetStateSyncContract } from "./contract.ts";
import { AgentPresetRegistry, toChatPreset } from "./index.ts";
import { sessionPresetIdField, type ChatPreset } from "./types.ts";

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
