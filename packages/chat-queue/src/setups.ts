import { ChatControlService } from "@harness/chat-control";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { StateSyncServerService } from "@harness/state-sync";
import { ChatQueueRpcContract, ChatQueueStateSyncContract } from "./contract.ts";
import { ChatQueueService } from "./index.ts";

export const useChatQueueContextSyncHook = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const queue = inject(ChatQueueService);
    const existing = optionalInject(Context);
    if (existing) {
      queue.bindContext(existing);
    } else {
      inject(ChatControlService).hooks.setupAgent.use((_, nextSetup) => {
        queue.bindContext(inject(Context));
        nextSetup();
      });
    }
    next();
  });
});

export const useChatQueueRunEndHook = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const queue = inject(ChatQueueService);
    inject(ChatControlService).hooks.runEnd.use((end, nextEnd) => {
      nextEnd();
      if (end.stopReason === "completed") queue.drainIfIdle();
    });
    next();
  });
});

export const useChatQueueStateSyncHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const queue = inject(ChatQueueService);
    inject(StateSyncServerService).useHandlers(ChatQueueStateSyncContract, {
      pending: () => queue.pendingHost,
      queue: () => queue.queueHost,
    });
    next();
  });
});

export const useChatQueueRpcHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const queue = inject(ChatQueueService);
    inject(RpcServerService).useHandlers(ChatQueueRpcContract, {
      push: (input) => queue.push(input),
      update: (input) => queue.update(input),
      remove: (input) => queue.remove(input),
      move: (input) => queue.move(input),
    });
    next();
  });
});
