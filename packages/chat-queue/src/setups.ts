import { StopField } from "@harness/agent-loop";
import { ChatControlService, isPendingUserInput } from "@harness/chat-control";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService } from "@harness/state-sync";
import { watch } from "reactivity";
import { ChatQueueRpcContract, ChatQueueStateSyncContract } from "./contract.ts";
import { ChatQueueService } from "./index.ts";

export const useChatQueuePendingSync = defineSetup(() => {
  const queue = inject(ChatQueueService);
  const context = inject(Context);
  watch(
    () => context.pending.filter(isPendingUserInput),
    (items) => {
      const current = queue.pendingHost.items;
      if (items.length === current.length && items.every((item, i) => item === current[i])) return;
      current.splice(0, current.length, ...items);
    },
    { immediate: true, flush: "sync" },
  );
});

export const useChatQueueIdleHook = defineSetup(() => {
  const queue = inject(ChatQueueService);
  const control = inject(ChatControlService);
  const context = inject(Context);
  control.hooks.idle.use((_, next) => {
    next();
    // A stop record means the loop ended by abort or error; only a clean idle drains.
    if (context.state.get(StopField) === undefined) queue.drainIfIdle();
  });
});

export const useChatQueueStateSyncHandlers = defineSetup(() => {
  const queue = inject(ChatQueueService);
  inject(StateSyncServerService).useHandlers(ChatQueueStateSyncContract, {
    pending: () => queue.pendingHost,
    queue: () => queue.queueHost,
  });
});

export const useChatQueueRpcHandlers = defineSetup(() => {
  const queue = inject(ChatQueueService);
  inject(RpcServerService).useHandlers(ChatQueueRpcContract, {
    push: (input) => queue.push(input),
    update: (input) => queue.update(input),
    remove: (input) => queue.remove(input),
    move: (input) => queue.move(input),
  });
});
