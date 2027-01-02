import { AllAccessCapabilities, useAccessGuard, useRequestAccess } from "@harness/access";
import { AgentLoop, StopField } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { AbortedErrorInfo } from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import {
  SessionAccessResource,
  SessionPromptCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import type { SessionId } from "@harness/session-manager/types";
import { StateSyncServerService } from "@harness/state-sync";
import { SessionInteractionService } from "@harness/user-interaction";
import { watch } from "reactivity";
import { SessionStatusHostService, SessionStatusService } from "./index.ts";
import {
  CompletedSessionStatus,
  FailedSessionStatus,
  SessionStatus,
  SessionStatusRpcContract,
  SessionStatusStateSyncContract,
} from "./variants.ts";

export const useSessionStatusHook = defineSetup(() => {
  const status = inject(SessionStatusService);
  const agentLoop = inject(AgentLoop);
  const context = inject(Context);
  const interaction = optionalInject(SessionInteractionService);
  watch(
    () => agentLoop.isRunning.value,
    (running) => {
      if (running) {
        status.set(undefined);
        return;
      }
      const stop = context.state.get(StopField);
      if (stop !== undefined && !(stop instanceof AbortedErrorInfo)) {
        status.set(FailedSessionStatus.create({ message: stop.message }));
      }
    },
    { flush: "sync" },
  );
  agentLoop.hooks.handleOutput.use(async (input, next) => {
    await next(input);
    if (!input.signal.aborted && !agentLoop.shouldSend()) {
      status.set(CompletedSessionStatus.create());
    }
  });
  status.hooks.status.use(
    (_, next) => SessionStatusService.deriveDefaultStatus(agentLoop, interaction) ?? next(),
  );
});

export const useSessionStatusStateSyncHandlers = defineSetup(() => {
  const host = inject(SessionStatusHostService);
  const requestAccess = useRequestAccess();
  useAccessGuard(SessionStatusStateSyncContract.endpoints.active.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(SessionStatusStateSyncContract, {
    active: ({ meta }) => {
      const access = requestAccess(meta);
      if (access.can(AllAccessCapabilities.create())) return host.active;
      const filtered = new Map<string, SessionStatus>();
      for (const [id, value] of host.active.items) {
        if (
          access.can(
            SessionReadCapability.create(),
            SessionAccessResource.create({ sessionId: id as SessionId }),
          )
        ) {
          filtered.set(id, value);
        }
      }
      return filtered;
    },
  });
});

export const useSessionStatusRpcHandlers = defineSetup(() => {
  const host = inject(SessionStatusHostService);
  const requestAccess = useRequestAccess();
  useAccessGuard(SessionStatusRpcContract.endpoints.acknowledge.route, () => true);
  inject(RpcServerService).useHandlers(SessionStatusRpcContract, {
    acknowledge: ({ sessionId }, ctx) => {
      requestAccess(ctx.meta).assert(
        SessionPromptCapability.create(),
        SessionAccessResource.create({ sessionId }),
      );
      return host.acknowledge(sessionId, ctx.signal);
    },
  });
});
