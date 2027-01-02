// @unocss-include
import { getDraftText, UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import { inject } from "@harness/di";
import { AssistantMessage, UserMessage, type Message } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { SessionOriginField, UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { ChatTabDescriptor, openChatTab } from "@harness/ui-chat-workbench";
import { MenuAction } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiTabsService, type OpenTabOptions } from "@harness/ui-tabs";
import { onScopeDispose } from "vue";
import { SidechatRpcContract } from "../contract.ts";
import { SidechatOrigin, type CreateSidechatOptions } from "../types.ts";

export class UiSidechatService {
  private readonly notifications = inject(UiNotificationService);
  private readonly sessions = inject(UiSessionManagerService);
  private readonly digests = inject(UiSessionDigestService);
  private readonly titles = inject(UiSessionTitleService);
  private readonly tabs = inject(UiTabsService);
  private readonly creators = new Map<SessionId, (options?: CreateSidechatOptions) => Promise<boolean>>();
  private readonly closedSidechats = new Set<SessionId>();
  private disposing = false;

  constructor() {
    onScopeDispose(() => {
      this.disposing = true;
    });
  }

  registerCreator(sessionId: SessionId, create: (options?: CreateSidechatOptions) => Promise<boolean>): () => void {
    this.creators.set(sessionId, create);
    return () => {
      if (this.creators.get(sessionId) === create) this.creators.delete(sessionId);
    };
  }

  create(sessionId: SessionId, options?: CreateSidechatOptions): Promise<boolean> {
    return this.creators.get(sessionId)?.(options) ?? Promise.resolve(false);
  }

  open(session: { readonly id: SessionId; readonly title?: string }, parentSessionId: SessionId): void {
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
        referenceGroupId: tabs.groupForPanel(parentTab?.tabId ?? "primary") ?? mainGroupId,
        belowWhenNarrowerThan: 600,
      },
    };
    this.closedSidechats.delete(session.id);
    openChatTab(
      tabs,
      this.titles,
      { id: session.id, title: session.title ?? "Side chat", sidechat: true },
      options,
    );
    const tab = [...tabs.tabs.values()].find(
      ({ descriptor }) =>
        descriptor instanceof ChatTabDescriptor &&
        descriptor.sidechat &&
        descriptor.sessionId === session.id,
    );
    if (tab) {
      tabs.runOnce(tab, "sidechat-close-state", () => {
        onScopeDispose(() => {
          if (this.disposing) return;
          const primaryDescriptor = this.tabs.get("primary")?.descriptor;
          const primaryId =
            primaryDescriptor instanceof ChatTabDescriptor ? primaryDescriptor.sessionId : undefined;
          if (primaryId && this.isAncestor(primaryId, session.id)) {
            this.closedSidechats.add(session.id);
          }
        });
      });
    }
  }

  private isAncestor(ancestorId: SessionId, nodeId: SessionId): boolean {
    let current: SessionId | undefined = nodeId;
    const visited = new Set<SessionId>();
    while (current !== undefined && !visited.has(current)) {
      visited.add(current);
      const parentId = this.digests.parentId(current);
      if (parentId === ancestorId) return true;
      current = parentId;
    }
    return false;
  }

  openSession(sessionId: SessionId): boolean {
    const primaryDescriptor = this.tabs.get("primary")?.descriptor;
    const primaryId =
      primaryDescriptor instanceof ChatTabDescriptor ? primaryDescriptor.sessionId : undefined;
    const origin = this.digests.get(sessionId).get(SessionOriginField);
    const parentId = this.digests.parentId(sessionId);
    if (origin instanceof SidechatOrigin && parentId !== undefined) {
      if (primaryId && this.isAncestor(primaryId, sessionId)) {
        this.open({ id: sessionId, title: this.titles.title(sessionId) }, parentId);
        return true;
      }
    }
    if (primaryId && primaryId !== sessionId) {
      const primaryParentId = this.digests.parentId(primaryId);
      if (
        !this.closedSidechats.has(primaryId) &&
        this.digests.get(primaryId).get(SessionOriginField) instanceof SidechatOrigin &&
        primaryParentId !== undefined &&
        this.isAncestor(sessionId, primaryId)
      ) {
        this.open({ id: primaryId, title: this.titles.title(primaryId) }, primaryParentId);
      }
    }
    return false;
  }

  buildPromptMenuItems(
    params: { readonly sessionId: SessionId; readonly message: Message; readonly input?: boolean },
    items: readonly MenuAction[],
  ): MenuAction[] {
    if (params.input || !(params.message instanceof UserMessage)) return [...items];
    return [
      ...items,
      MenuAction.create({
        id: "sidechat",
        label: "Start Side Chat Before This Message",
        run: async () => {
          await this.create(params.sessionId, { beforeMessageId: params.message.id });
        },
      }),
    ];
  }

  buildTurnMenuItems(
    params: { readonly sessionId: SessionId; readonly message: Message; readonly input?: boolean },
    items: readonly MenuAction[],
  ): MenuAction[] {
    if (params.input || !(params.message instanceof AssistantMessage)) {
      return [...items];
    }
    const afterMessageId = params.message.id;
    return [
      ...items,
      MenuAction.create({
        id: "sidechat",
        icon: "i-codicon-comment-discussion",
        label: "Start Side Chat After This Turn",
        run: async () => {
          await this.create(params.sessionId, { afterMessageId });
        },
      }),
    ];
  }

  registerForChat(sessionId: SessionId): void {
    const composer = inject(UiComposerService);
    const slashCommands = inject(UiSlashCommandsService);
    const rpc = inject(RpcClientService).use(SidechatRpcContract);
    let creating = false;
    const create = async (options?: CreateSidechatOptions, notifyFailure = true): Promise<boolean> => {
      if (creating) return false;
      creating = true;
      try {
        const primaryDescriptor = this.tabs.get("primary")?.descriptor;
        const id = await rpc.create(options ?? {});
        if (this.tabs.get("primary")?.descriptor === primaryDescriptor) {
          this.open({ id }, sessionId);
        }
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
