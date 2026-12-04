import { inject } from "@harness/di";
import { SidechatOrigin, type CreateSidechatOptions } from "../types.ts";
import { ChatTabDescriptor, openChatTab } from "@harness/ui-chat-workbench";
import { SessionOriginField, UiSessionsService, type SessionView } from "@harness/ui-sessions";
import { PRIMARY_PANEL_ID, UiTabsService, UiWorkbenchService, type OpenTabOptions } from "@harness/ui-workbench";

export class UiSidechatService {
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
    const origin = session.meta.get(SessionOriginField);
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
        primarySession.parentId !== undefined &&
        this.isAncestor(session.id, primarySession)
      ) {
        this.open(primarySession, primarySession.parentId);
      }
    }
    return false;
  }
}
