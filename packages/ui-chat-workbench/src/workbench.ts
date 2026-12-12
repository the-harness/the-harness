import { brand } from "@harness/brand";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiSessionArchiveService } from "@harness/session-archive/ui";
import type { SessionId } from "@harness/session-manager/types";
import { ChatPanel } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { registerChatSlashCommands } from "./commands.ts";
import { resolveChatPrimaryView, restoreActiveSessionPrimary } from "./primaryView.ts";
import {
  cleanupRemovedSessionViews,
  syncChatTabTitles,
  watchSidechatTabsOnPrimaryChange,
} from "./tabSync.ts";
import { syncWorkspaceFromPrimary } from "./workspaceSync.ts";
import ChatWelcomeHost from "./components/ChatWelcomeHost.vue";
import { ChatTabDescriptor, openChatTab } from "./tabs/ChatTab.ts";

export const useChatWelcomeView = defineSetup(() => {
  inject(UiWorkbenchService).usePrimary({
    id: "welcome",
    priority: 0,
    resolve: () => ({
      title: "Welcome",
      icon: "i-codicon-sparkle",
      component: ChatWelcomeHost,
    }),
  });
});

export const useChatTabRenderer = defineSetup(() => {
  inject(UiTabsService).useRenderer({
    descriptor: ChatTabDescriptor,
    component: ChatPanel,
    icon: "i-codicon-chat-sparkle",
    location: "within",
  });
});

export const useChatPrimaryView = defineSetup(() => {
  const sessions = optionalInject(UiSessionsService);
  if (!sessions) return;
  inject(UiWorkbenchService).usePrimary({
    id: "chat",
    priority: 20,
    resolve: (target) => resolveChatPrimaryView(target, sessions),
  });
});

export const useChatTabTitleSync = defineSetup(() => {
  const sessions = optionalInject(UiSessionsService);
  if (!sessions) return;
  syncChatTabTitles(sessions, inject(UiTabsService));
});

export const useChatStartupRestore = defineSetup(() => {
  const sessions = optionalInject(UiSessionsService);
  if (!sessions) return;
  restoreActiveSessionPrimary(sessions, inject(UiWorkbenchService));
});

export const useChatWorkspaceSync = defineSetup(() => {
  const sessions = optionalInject(UiSessionsService);
  const workspaces = optionalInject(UiWorkspaceService);
  if (!sessions || !workspaces) return;
  syncWorkspaceFromPrimary(sessions, workspaces, inject(UiWorkbenchService));
});

export const useChatSlashCommands = defineSetup(() => {
  const sessions = optionalInject(UiSessionsService);
  const chatManager = optionalInject(UiChatManagerService);
  if (!sessions || !chatManager) return;
  const workbench = inject(UiWorkbenchService);
  const modelSelection = optionalInject(UiModelSelectionService);
  chatManager.hooks.setupChat.use((chat, next) => {
    registerChatSlashCommands(chat, sessions, workbench, modelSelection);
    next();
  });
});

export const useChatSessionOpenTabHook = defineSetup(() => {
  const sessions = optionalInject(UiSessionsService);
  if (!sessions) return;
  const tabs = inject(UiTabsService);
  sessions.hooks.openTab.use((item, next) => {
    if (next() === true) return true;
    openChatTab(tabs, sessions, item);
    return true;
  });
});

export const useChatSessionOpenHook = defineSetup(() => {
  const sessions = optionalInject(UiSessionsService);
  if (!sessions) return;
  const workbench = inject(UiWorkbenchService);
  const workspaces = optionalInject(UiWorkspaceService);
  sessions.hooks.open.use((item, next) => {
    if (next() === true) return true;
    sessions.activeId.value = item.id;
    if (workspaces) workspaces.activeWorkspaceId.value = item.workspaceId;
    workbench.openPrimary("session", item.id);
    return true;
  });
});

export const useChatSidechatCleanup = defineSetup(() => {
  const sessions = optionalInject(UiSessionsService);
  if (!sessions) return;
  watchSidechatTabsOnPrimaryChange(sessions, inject(UiTabsService), inject(UiWorkbenchService));
});

export const useChatSessionRemoveHook = defineSetup(() => {
  const sessions = optionalInject(UiSessionsService);
  if (!sessions) return;
  const tabs = inject(UiTabsService);
  const workbench = inject(UiWorkbenchService);
  const workspaces = optionalInject(UiWorkspaceService);
  sessions.hooks.remove.use((id, next) => {
    cleanupRemovedSessionViews(id, sessions, tabs, workbench, workspaces);
    next();
  });
});

export const useChatSessionArchiveHook = defineSetup(() => {
  const sessions = optionalInject(UiSessionsService);
  const archiveService = optionalInject(UiSessionArchiveService);
  if (!sessions || !archiveService) return;
  const tabs = inject(UiTabsService);
  const workbench = inject(UiWorkbenchService);
  const workspaces = optionalInject(UiWorkspaceService);
  archiveService.hooks.archive.use((id, next) => {
    cleanupRemovedSessionViews(brand<SessionId>(id), sessions, tabs, workbench, workspaces);
    next();
  });
});
