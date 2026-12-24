import { useAccessGuard } from "@harness/access";
import { AgentLoop } from "@harness/agent-loop";
import { defineSetup, inject } from "@harness/di";
import {
  SessionControlCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { AbortedErrorInfo } from "@harness/llm";
import { useAgentLoopRetryErrorHook } from "@harness/llm-retry/setups";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { watch } from "reactivity";
import { ChatControlRpcContract, ChatControlStateSyncContract } from "./contract.ts";
import { ChatControlService, SteeredStopReason } from "./index.ts";

export const useChatControlRunWatch = defineSetup(() => {
  const control = inject(ChatControlService);
  const loop = inject(AgentLoop);
  let active = false;
  loop.hooks.constructMessages.use((input, next) => {
    if (!input.readOnly) {
      control.beginStep();
    }
    return next(input);
  });
  watch(
    () => loop.isRunning.value || (active && loop.shouldSend()),
    (next) => {
      if (next === active) return;
      if (next) {
        active = true;
        control.beginActivity();
        return;
      }
      control.endActivity();
      active = control.isRunning.value;
    },
    { immediate: true, flush: "sync" },
  );
});

export const useChatControlStreamChunkHook = defineSetup(() => {
  const control = inject(ChatControlService);
  inject(AgentLoop).hooks.streamChunk.use((chunk, next) => {
    control.observeChunk(chunk);
    return next();
  });
});

export const useChatControlOutputHook = defineSetup(() => {
  const control = inject(ChatControlService);
  inject(AgentLoop).hooks.handleOutput.use(async ({ response }, next) => {
    control.recordOutput(response);
    await next();
  });
});

export const useChatControlErrorHook = defineSetup(() => {
  const control = inject(ChatControlService);
  inject(AgentLoop).hooks.handleError.use(async ({ error }, next) => {
    // Steering preempts the step to resend with the steer input, so it leaves no stop record.
    if (error instanceof SteeredStopReason) return;
    try {
      await next();
    } catch (unhandled) {
      if (!(error instanceof AbortedErrorInfo)) {
        control.recordFailure(unhandled instanceof Error ? unhandled.message : String(unhandled));
      }
      throw unhandled;
    }
  });
});

export const useChatControlRetryErrorHook = defineSetup(() => {
  const control = inject(ChatControlService);
  useAgentLoopRetryErrorHook({ onRetry: (event) => control.setRetryNotice(event) });
});

export const useChatControlSteerToolHook = defineSetup(() => {
  const control = inject(ChatControlService);
  inject(ToolCallService).hooks.execute.use((input, next) =>
    next({ ...input, steerSignal: control.steerSignal }),
  );
});

export const useChatControlStateSyncHandlers = defineSetup(() => {
  const control = inject(ChatControlService);
  useAccessGuard(
    [
      ChatControlStateSyncContract.endpoints.active.readRoute,
      ChatControlStateSyncContract.endpoints.notice.readRoute,
    ],
    (a) => a.can(SessionReadCapability.create()),
  );
  inject(StateSyncServerService).useHandlers(ChatControlStateSyncContract, {
    active: () => control.active,
    notice: () => control.notice,
  });
});

export const useChatControlRpcHandlers = defineSetup(() => {
  const control = inject(ChatControlService);
  useAccessGuard(
    [
      ChatControlRpcContract.endpoints.abort.route,
      ChatControlRpcContract.endpoints.resume.route,
      ChatControlRpcContract.endpoints.steer.route,
    ],
    (a) => a.can(SessionControlCapability.create()),
  );
  inject(RpcServerService).useHandlers(ChatControlRpcContract, {
    abort: () => control.abort(),
    resume: () => control.resume(),
    steer: () => control.steer(),
  });
});
