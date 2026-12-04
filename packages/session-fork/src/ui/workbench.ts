import { defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { AssistantMessage, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { UiChatMenuService } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { ChatTurnActionsSlot } from "@harness/ui-chat-transcript";
import { MenuAction } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { onScopeDispose } from "vue";
import { SessionForkRpcContract } from "../contract.ts";
import type { SessionForkOptions } from "../types.ts";
import ForkTurnButton from "./ForkTurnButton.vue";
import { UiSessionForkService } from "./index.ts";

export const useSessionForkWorkbench = defineSetup(() => {
  useServices([UiSessionForkService]);
  const sessionFork = inject(UiSessionForkService);
  const sessions = inject(UiSessionsService);
  const workbench = inject(UiWorkbenchService);
  const notifications = inject(UiNotificationService);
  const chatManager = inject(UiChatManagerService);
  const chatMenu = optionalInject(UiChatMenuService);

  ChatTurnActionsSlot.use(ForkTurnButton);

  if (chatMenu) {
    chatMenu.menu.groups.prompt.use(({ sessionId, message, input }, next) => {
      const items = next();
      if (input || !(message instanceof UserMessage)) return items;
      return [
        ...items,
        new MenuAction({
          id: "fork",
          label: "Fork Session Before This Message",
          run: () => void sessionFork.fork(sessionId, { beforeMessageId: message.id }),
        }),
      ];
    });

    chatMenu.menu.groups.turn.use(({ sessionId, message, input }, next) => {
      const items = next();
      if (input || !(message instanceof AssistantMessage) || chatManager.transcript(sessionId).isStreaming(message)) {
        return items;
      }
      return [
        ...items,
        new MenuAction({
          id: "fork",
          icon: "i-codicon-worktree",
          label: "Fork Session After This Turn",
          run: () => void sessionFork.fork(sessionId, { afterMessageId: message.id }),
        }),
      ];
    });
  }

  chatManager.hooks.setupChat.use((chat, next) => {
    const slashCommands = inject(UiSlashCommandsService);
    const rpc = inject(RpcClientService).use(SessionForkRpcContract);
    let forking = false;
    const fork = async (options?: SessionForkOptions): Promise<boolean> => {
      if (forking) return false;
      forking = true;
      try {
        const id = await rpc.fork(options);
        sessions.activeId.value = id;
        workbench.openPrimary("session", id);
        return true;
      } catch (error) {
        notifications.error(error instanceof Error ? error.message : "Could not fork session.");
        return false;
      } finally {
        forking = false;
      }
    };
    onScopeDispose(sessionFork.registerCreator(chat.sessionId, fork));

    slashCommands.hooks.collect.use((_, nextCommands) => [
      ...nextCommands(),
      {
        name: "fork",
        description: "Fork this conversation into a new session",
        execute: async (args) => {
          if (args) {
            notifications.warning("Use /fork without arguments.");
            return;
          }
          await fork();
        },
      },
    ]);

    next();
  });
});
