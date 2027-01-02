import { useAccessGuard, useRequestAccess } from "@harness/access";
import { AcpSessionRuntime } from "@harness/acp-runtime";
import { AgentLoop, commitInFlightDraft } from "@harness/agent-loop";
import { AgentPresetRegistry } from "@harness/agent-preset";
import { Context } from "@harness/context";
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

export const useAcpAgentLoopHook = defineSetup(() => {
  const context = inject(Context);
  const loop = inject(AgentLoop);
  const runtime = inject(AcpSessionRuntime);

  loop.hooks.handleOutput.use(async ({ response }, next) => {
    // The ACP agent already consumed its tool results, so they must not trigger another request.
    commitInFlightDraft(context, runtime.collectToolResults(response.message, false));
    await next();
  });
});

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
    setMode: async ({ sessionId, mode }, ctx) => {
      if (sessionManager && !(await sessionManager.exists(sessionId))) return;
      requestAccess(ctx.meta).assert(
        SessionControlCapability.create(),
        SessionAccessResource.create({ sessionId }),
      );
      await digestStore?.load(sessionId);
      digestStore?.get(sessionId).set(AcpModeField, mode);
    },
  });
});
