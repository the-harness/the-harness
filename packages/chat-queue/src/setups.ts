import {
  OwnerAccessPrincipal,
  useAccessGuard,
  useRequestAccess,
  type AccessPrincipal,
} from "@harness/access";
import { ChatControlService, isPendingUserInput } from "@harness/chat-control";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { MessageMeta, UserMessage } from "@harness/llm";
import { messagePrincipalField } from "@harness/llm/access";
import { RpcServerService } from "@harness/rpc";
import {
  SessionPromptCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { StateSyncServerService } from "@harness/state-sync";
import { watch } from "reactivity";
import { ChatQueueRpcContract, ChatQueueStateSyncContract } from "./contract.ts";
import { ChatQueueService } from "./index.ts";

function stampMessagePrincipal(message: UserMessage, principal: AccessPrincipal): UserMessage {
  const meta = new MessageMeta(message.meta);
  if (principal instanceof OwnerAccessPrincipal) {
    meta.delete(messagePrincipalField);
  } else {
    meta.set(messagePrincipalField, principal);
  }
  return UserMessage.create({
    id: message.id,
    meta,
    content: [...message.content],
    triggersStep: message.triggersStep,
  });
}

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
  control.hooks.idle.use((_, next) => {
    next();
    queue.drainIfIdle();
  });
});

export const useChatQueueStateSyncHandlers = defineSetup(() => {
  const queue = inject(ChatQueueService);
  useAccessGuard(
    [
      ChatQueueStateSyncContract.endpoints.pending.readRoute,
      ChatQueueStateSyncContract.endpoints.queue.readRoute,
    ],
    (a) => a.can(SessionReadCapability.create()),
  );
  inject(StateSyncServerService).useHandlers(ChatQueueStateSyncContract, {
    pending: () => queue.pendingHost,
    queue: () => queue.queueHost,
  });
});

export const useChatQueueRpcHandlers = defineSetup(() => {
  const queue = inject(ChatQueueService);
  const requestAccess = useRequestAccess();
  const { push, update, remove, move } = ChatQueueRpcContract.endpoints;
  useAccessGuard([push.route, update.route, remove.route, move.route], (a) =>
    a.can(SessionPromptCapability.create()),
  );
  inject(RpcServerService).useHandlers(ChatQueueRpcContract, {
    push: (input, ctx) => {
      const principal = requestAccess(ctx.meta).authority.principal;
      return queue.push({
        target: input.target,
        messages: input.messages.map((message) => stampMessagePrincipal(message, principal)),
      });
    },
    update: (input, ctx) => {
      const principal = requestAccess(ctx.meta).authority.principal;
      return queue.update({
        target: input.target,
        id: input.id,
        message: stampMessagePrincipal(input.message, principal),
      });
    },
    remove: (input) => queue.remove(input),
    move: (input) => queue.move(input),
  });
});
