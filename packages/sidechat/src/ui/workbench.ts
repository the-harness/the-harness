import { defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { AssistantMessage, UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { SidechatRpcContract } from "../contract.ts";
import { SidechatOrigin, type CreateSidechatOptions } from "../types.ts";
import { ChatTurnActionsSlot } from "@harness/ui-chat-transcript";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiChatMenuService } from "@harness/ui-chat";
import { getDraftText, UiComposerService, withDraftText } from "@harness/ui-composer";
import { MenuAction } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";
import { SessionOriginField, UiSessionsService } from "@harness/ui-sessions";
import { onScopeDispose } from "vue";
import { UiSidechatService } from "./index.ts";
import SidechatTurnButton from "./SidechatTurnButton.vue";

export const useSidechatWorkbench = defineSetup(() => {
  useServices([UiSidechatService]);
  const sidechat = inject(UiSidechatService);
  const sessions = inject(UiSessionsService);
  const notifications = inject(UiNotificationService);
  const chatManager = inject(UiChatManagerService);
  const chatWorkbench = optionalInject(UiChatMenuService);

  ChatTurnActionsSlot.use(SidechatTurnButton);

  sessions.hooks.label.use((meta, next) =>
    meta.get(SessionOriginField) instanceof SidechatOrigin ? "Side chat" : next());
  sessions.hooks.open.use(
    (session, next) => {
      if (!sidechat.openSession(session)) next();
    },
    chatWorkbench?.openAnchor ? { before: chatWorkbench.openAnchor } : undefined,
  );

  if (chatWorkbench) {
    chatWorkbench.menu.groups.prompt.use(({ sessionId, message, input }, next) => {
      const items = next();
      if (input || !(message instanceof UserMessage)) return items;
      return [...items, new MenuAction({
        id: "sidechat",
        label: "Start Side Chat Before This Message",
        run: async () => { await sidechat.create(sessionId, { beforeMessageId: message.id }); },
      })];
    });

    chatWorkbench.menu.groups.turn.use(({ sessionId, message, input }, next) => {
      const items = next();
      if (input || !(message instanceof AssistantMessage) || chatManager.transcript(sessionId).isStreaming(message)) {
        return items;
      }
      const afterMessageId = message.id;
      return [...items, new MenuAction({
        id: "sidechat",
        icon: "i-codicon-comment-discussion",
        label: "Start Side Chat After This Turn",
        run: async () => { await sidechat.create(sessionId, { afterMessageId }); },
      })];
    });
  }

  chatManager.hooks.setupChat.use((chat, next) => {
    const composer = inject(UiComposerService);
    const slashCommands = inject(UiSlashCommandsService);
    const rpc = inject(RpcClientService).use(SidechatRpcContract);
    let creating = false;
    const create = async (options?: CreateSidechatOptions): Promise<boolean> => {
      if (creating) return false;
      creating = true;
      try {
        // The catalog can deliver the new session before the create call returns.
        const currentId = sessions.current.value?.id;
        if (currentId && currentId !== sessions.activeId.value) sessions.activeId.value = currentId;
        sidechat.open({ id: await rpc.create(options ?? {}) }, chat.sessionId);
        return true;
      } catch (error) {
        notifications.error(error instanceof Error ? error.message : "Could not open a side chat.");
        return false;
      } finally {
        creating = false;
      }
    };
    onScopeDispose(sidechat.registerCreator(chat.sessionId, create));

    slashCommands.hooks.collect.use((_, nextCommands) => [
      ...nextCommands(),
      {
        name: "side",
        description: "Start a side chat from this session",
        execute: async (args) => {
          if (args) {
            notifications.warning("Use /side without arguments.");
            return;
          }
          const draft = getDraftText(composer.draft.value);
          if (await create() && getDraftText(composer.draft.value) === draft) {
            composer.draft.value = withDraftText(composer.draft.value, "");
          }
        },
      },
    ]);

    next();
  });
});
