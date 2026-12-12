import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService } from "@harness/state-sync";
import { SessionInteractionService } from "@harness/user-interaction";
import { watch } from "reactivity";
import { SessionStatusHostService, SessionStatusService } from "./index.ts";
import {
  CompletedSessionStatus,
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
      if (running) status.set(undefined);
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
    (_, next) =>
      SessionStatusService.deriveDefaultStatus(agentLoop, context, interaction) ?? next(),
  );
});

export const useSessionStatusStateSyncHandlers = defineSetup(() => {
  const host = inject(SessionStatusHostService);
  inject(StateSyncServerService).useHandlers(SessionStatusStateSyncContract, {
    active: () => host.active,
  });
});

export const useSessionStatusRpcHandlers = defineSetup(() => {
  const host = inject(SessionStatusHostService);
  inject(RpcServerService).useHandlers(SessionStatusRpcContract, {
    acknowledge: ({ sessionId }, ctx) => host.acknowledge(sessionId, ctx.signal),
  });
});
