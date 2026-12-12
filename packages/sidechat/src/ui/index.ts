// @unocss-include
import { getDraftText, UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { inject } from "@harness/di";
import { AssistantMessage, UserMessage, type Message } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { ChatTabDescriptor, openChatTab } from "@harness/ui-chat-workbench";
import { MenuAction } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";
import { SessionOriginField, UiSessionsService, type SessionView } from "@harness/ui-sessions";
import { PRIMARY_PANEL_ID, UiTabsService, UiWorkbenchService, type OpenTabOptions } from "@harness/ui-workbench";
import { onScopeDispose } from "vue";
import { SidechatRpcContract } from "../contract.ts";
import { SidechatOrigin, type CreateSidechatOptions } from "../types.ts";

export class UiSidechatService {
  private readonly chatManager = inject(UiChatManagerService);
  private readonly notifications = inject(UiNotificationService);
  private readonly sessions = inject(UiSessionsService);
  private readonly tabs = inject(UiTabsService);
  private readonly workbench = inject(UiWorkbenchService);
  private readonly creators = new Map<string, (options?: CreateSidechatOptions) => Promise<boolean>>();

  registerCreator(sessionId: string, create: (options?: CreateSidechatOptions) => Promise<boolean>): () => void {
    this.creators.set(sessionId, create);
    return () => {
      if (this.creators.get(sessionId) === create) this.creators.delete(sessionId);
    };
  }

  create(sessionId: string, options?: CreateSidechatOptions): Promise<boolean> {
    return this.creators.get(sessionId)?.(options) ?? Promise.resolve(false);
  }

  open(session: { readonly id: string; readonly title?: string }, parentSessionId: string): void {
    const tabs = this.tabs;
    const chatTabs = [...tabs.tabs.values()].filter(({ descriptor }) => descriptor instanceof ChatTabDescriptor);
    const parentTab = chatTabs.find(({ descriptor }) => (descriptor as ChatTabDescriptor).sessionId === parentSessionId);
    const mainGroupId = tabs.primaryGroupId.value;
    const sideGroupId = chatTabs
      .filter(({ descriptor }) => (descriptor as ChatTabDescriptor).sidechat)
      .map(({ tabId }) => tabs.groupForPanel(tabId))
      .find((id) => id !== undefined && id !== mainGroupId);
    const options: OpenTabOptions = sideGroupId ? { groupId: sideGroupId } : {
      split: {
        direction: "right",
        referenceGroupId: tabs.groupForPanel(parentTab?.tabId ?? PRIMARY_PANEL_ID) ?? mainGroupId,
        belowWhenNarrowerThan: 600,
      },
    };
    openChatTab(
      tabs,
      this.sessions,
      { id: session.id, title: session.title ?? "Side chat", sidechat: true },
      options,
    );
  }

  private isAncestor(ancestorId: string, node: SessionView): boolean {
    const byId = new Map(this.sessions.sessions.value.map((item) => [item.id, item]));
    let current: SessionView | undefined = node;
    const visited = new Set<string>();
    while (current?.parentId && !visited.has(current.id)) {
      visited.add(current.id);
      if (current.parentId === ancestorId) return true;
      current = byId.get(current.parentId);
    }
    return false;
  }

  openSession(session: SessionView): boolean {
    const primaryId =
      this.workbench.primaryTarget.value?.kind === "session" ? this.workbench.primaryTarget.value.id : undefined;
    const origin = session.digest.get(SessionOriginField);
    if (origin instanceof SidechatOrigin && session.parentId !== undefined) {
      if (primaryId && this.isAncestor(primaryId, session)) {
        this.open(session, session.parentId);
        return true;
      }
    }
    if (primaryId && primaryId !== session.id) {
      const primarySession = this.sessions.sessions.value.find((item) => item.id === primaryId);
      if (
        primarySession &&
        primarySession.digest.get(SessionOriginField) instanceof SidechatOrigin &&
        primarySession.parentId !== undefined &&
        this.isAncestor(session.id, primarySession)
      ) {
        this.open(primarySession, primarySession.parentId);
      }
    }
    return false;
  }

  buildPromptMenuItems(
    params: { readonly sessionId: string; readonly message: Message; readonly input?: boolean },
    items: readonly MenuAction[],
  ): MenuAction[] {
    if (params.input || !(params.message instanceof UserMessage)) return [...items];
    return [
      ...items,
      new MenuAction({
        id: "sidechat",
        label: "Start Side Chat Before This Message",
        run: async () => {
          await this.create(params.sessionId, { beforeMessageId: params.message.id });
        },
      }),
    ];
  }

  buildTurnMenuItems(
    params: { readonly sessionId: string; readonly message: Message; readonly input?: boolean },
    items: readonly MenuAction[],
  ): MenuAction[] {
    if (
      params.input ||
      !(params.message instanceof AssistantMessage) ||
      this.chatManager.scope(params.sessionId).get(UiChatTranscriptService).isStreaming(params.message)
    ) {
      return [...items];
    }
    const afterMessageId = params.message.id;
    return [
      ...items,
      new MenuAction({
        id: "sidechat",
        icon: "i-codicon-comment-discussion",
        label: "Start Side Chat After This Turn",
        run: async () => {
          await this.create(params.sessionId, { afterMessageId });
        },
      }),
    ];
  }

  registerForChat(sessionId: string): void {
    const composer = inject(UiComposerService);
    const slashCommands = inject(UiSlashCommandsService);
    const rpc = inject(RpcClientService).use(SidechatRpcContract);
    let creating = false;
    const create = async (options?: CreateSidechatOptions, notifyFailure = true): Promise<boolean> => {
      if (creating) return false;
      creating = true;
      try {
        // The catalog can deliver the new session before the create call returns.
        const currentId = this.sessions.current.value?.id;
        if (currentId && currentId !== this.sessions.activeId.value) this.sessions.activeId.value = currentId;
        const target = this.workbench.primaryTarget.value;
        const id = await rpc.create(options ?? {});
        if (this.workbench.primaryTarget.value === target) this.open({ id }, sessionId);
        return true;
      } catch (error) {
        if (!notifyFailure) throw error;
        this.notifications.error(error instanceof Error ? error.message : "Could not open a side chat.");
        return false;
      } finally {
        creating = false;
      }
    };
    onScopeDispose(this.registerCreator(sessionId, create));

    slashCommands.hooks.collect.use((_, nextCommands) => [
      ...nextCommands(),
      {
        name: "side",
        description: "Start a side chat from this session",
        execute: async (args) => {
          if (args) {
            throw new Error("Use /side without arguments.");
          }
          const draft = getDraftText(composer.draft.value);
          if (!(await create(undefined, false))) throw new Error("A side chat is already being opened.");
          if (getDraftText(composer.draft.value) === draft) {
            composer.draft.value = withDraftText(composer.draft.value, "");
          }
        },
      },
    ]);
  }
}
