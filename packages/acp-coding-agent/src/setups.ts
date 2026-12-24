import { useAccessGuard, useRequestAccess } from "@harness/access";
import { AgentPresetRegistry } from "@harness/agent-preset";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestStore } from "@harness/session-digest";
import { SessionManager } from "@harness/session-manager";
import {
  SessionAccessResource,
  SessionControlCapability,
} from "@harness/session-manager/access";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed } from "reactivity";
import { AcpModeRpcContract, AcpModeStateSyncContract, type AcpPresetModes } from "./contract.ts";
import { AcpAgentPreset, createAcpAgentPreset, type AcpAgentPresetOptions } from "./preset.ts";
import { AcpModeField } from "./types.ts";

export const useAcpAgentPreset = defineSetup((options: AcpAgentPresetOptions) => {
  inject(AgentPresetRegistry).usePreset(createAcpAgentPreset(options));
});

export const useAcpModeHandlers = defineSetup(() => {
  const presets = optionalInject(AgentPresetRegistry);
  const digestStore = optionalInject(SessionDigestStore);
  const sessionManager = optionalInject(SessionManager);
  const requestAccess = useRequestAccess();

  const modes = new SyncedValueHost<Readonly<Record<string, AcpPresetModes>>>(
    computed(() => {
      const out: Record<string, AcpPresetModes> = {};
      if (!presets) return out;
      for (const preset of presets.presets.values()) {
        if (preset instanceof AcpAgentPreset && preset.modes && preset.modes.length > 0) {
          out[preset.id] = {
            modes: preset.modes,
            defaultModeId: preset.defaultModeId,
          };
        }
      }
      return out;
    }),
  );

  useAccessGuard(AcpModeStateSyncContract.endpoints.modes.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(AcpModeStateSyncContract, {
    modes: () => modes,
  });

  useAccessGuard(AcpModeRpcContract.endpoints.setMode.route, () => true);
  inject(RpcServerService).useHandlers(AcpModeRpcContract, {
    setMode: ({ sessionId, mode }, ctx) => {
      if (sessionManager && !sessionManager.sessions.has(sessionId)) return;
      requestAccess(ctx.meta).assert(
        SessionControlCapability.create(),
        SessionAccessResource.create({ sessionId }),
      );
      digestStore?.get(sessionId).set(AcpModeField, mode);
    },
  });
});
