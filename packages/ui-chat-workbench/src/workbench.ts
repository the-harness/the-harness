// @unocss-include
import { brand } from "@harness/brand";
import { UiComposerService, useComposerQueueDelivery } from "@harness/chat-composer/ui";
import { UiChatControlService } from "@harness/chat-control/ui";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import {
  createDescriptor,
  defineSetup,
  inject,
  optionalInject,
  trackSetupDependency,
  useServices,
  useSetup,
} from "@harness/di";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiSessionArchiveService } from "@harness/session-archive/ui";
import { ChatEmptyContextSlot } from "@harness/chat-welcome";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import {
  RunningSessionStatus,
  UiSessionStatusService,
  WaitingForUserSessionStatus,
} from "@harness/session-status/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { UiSkillsService } from "@harness/skills/ui";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { UiToolCallService } from "@harness/tool-call/ui";
import { ChatPanel } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiCommandsService } from "@harness/ui-commands";
import { UiComposerHistoryService } from "@harness/ui-composer-history";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { UiTabsService } from "@harness/ui-tabs";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { UiWorkspaceManagerService, workspaceRootsField } from "@harness/ui-workspace";
import { onScopeDispose, watch } from "vue";
import { registerChatSlashCommands } from "./commands.ts";
import { resolveChatPrimaryView, restoreActiveSessionPrimary } from "./primaryView.ts";
import {
  cleanupRemovedSessionViews,
  syncChatTabTitles,
  watchSidechatTabsOnPrimaryChange,
} from "./tabSync.ts";
import { syncWorkspaceFromPrimary } from "./workspaceSync.ts";
import ChatEmptyWorkspaceContext from "./components/ChatEmptyWorkspaceContext.vue";
import ChatWelcomeHost from "./components/ChatWelcomeHost.vue";
import ConversationStatus from "./components/ConversationStatus.vue";
import { ChatTabDescriptor, openChatTab } from "./tabs/ChatTab.ts";

function retainWhile(
  chatManager: UiChatManagerService,
  sessionId: SessionId,
  predicate: () => boolean,
): void {
  let release: (() => void) | undefined;
  const stop = watch(
    predicate,
    (active) => {
      if (active) {
        release ??= chatManager.retain(sessionId);
      } else {
        release?.();
        release = undefined;
      }
    },
    { immediate: true, flush: "sync" },
  );
  onScopeDispose(() => {
    stop();
    release?.();
    release = undefined;
  });
}

export const useCoreChatServices = defineSetup(() => {
  const chatManager = optionalInject(UiChatManagerService);
  const sessions = optionalInject(UiSessionManagerService);
  if (!chatManager || !sessions) return;
  const sessionStatus = optionalInject(UiSessionStatusService);

  chatManager.hooks.setupChat.use(({ sessionId }, next) => {
    useServices([
      UiSkillsService,
      UiSlashCommandsService,
      createDescriptor(UiComposerService, sessionId),
      UiComposerHistoryService,
      UiToolCallService,
    ]);
    useSetup(() => {
      const composer = inject(UiComposerService);
      const toolCall = inject(UiToolCallService);
      retainWhile(chatManager, sessionId, () => {
        const status = sessionStatus?.get(sessionId);
        return (
          status instanceof RunningSessionStatus ||
          status instanceof WaitingForUserSessionStatus ||
          toolCall.releasableCallIds.value.length > 0 ||
          composer.startingMessage.value !== undefined ||
          composer.draft.value.length > 0
        );
      });
    });
    // Mirrors the backend, which serves transcript and queue only for non-draft sessions.
    useSetup(() => {
      const draft = trackSetupDependency(() => {
        const session = sessions.sessions.value.find((item) => item.id === sessionId);
        return !session || session.draft === true;
      });
      if (draft) return;
      useServices([UiChatControlService, UiChatTranscriptService, UiChatQueueService]);
      useComposerQueueDelivery();
      const control = inject(UiChatControlService);
      const queue = inject(UiChatQueueService);
      retainWhile(
        chatManager,
        sessionId,
        () =>
          control.isRunning.value ||
          queue.queue.value.length > 0 ||
          queue.pending.value.length > 0,
      );
    });
    next();
  });

  optionalInject(UiSessionArchiveService)?.hooks.archive.use((id, next) => {
    chatManager.dispose(brand<SessionId>(id));
    next();
  });

  if (sessionStatus) {
    watch(sessions.activeId, (activeId, previousId) => {
      if (previousId) sessionStatus.acknowledge(previousId);
      if (activeId) sessionStatus.acknowledge(activeId);
    });

    if (typeof document !== "undefined") {
      const onVisibilityChange = () => {
        const activeId = sessions.activeId.value;
        if (document.visibilityState === "visible" && activeId) {
          sessionStatus.acknowledge(activeId);
        }
      };
      document.addEventListener("visibilitychange", onVisibilityChange);
      onScopeDispose(() => {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      });
    }
  }
});

export const useNewConversationCommand = defineSetup(() => {
  const launcher = optionalInject(UiSessionLauncherService);
  if (!launcher) return;
  const openDraft = () => launcher.openDraft();
  const shortcuts = optionalInject(UiKeybindingsService)?.use(
    "workbench.shell",
    {
      newConversation: {
        label: "New Conversation",
        key: "mod+n",
        when: () => {
          const active = document.activeElement;
          return !(
            active instanceof HTMLElement &&
            (active.matches("input, textarea, select") ||
              active.isContentEditable ||
              active.closest('[role="dialog"], [role="alertdialog"], [role="menu"]'))
          );
        },
        run: openDraft,
      },
    },
    { category: "Workbench" },
  );
  optionalInject(UiCommandsService)?.useCommand("new-conversation", openDraft, {
    title: "New conversation",
    icon: "i-codicon-add",
    shortcut: shortcuts?.newConversation,
  });
});

export const useChatReleaseToolsKeybinding = defineSetup(() => {
  const sessions = optionalInject(UiSessionManagerService);
  const chatManager = optionalInject(UiChatManagerService);
  const keybindings = optionalInject(UiKeybindingsService);
  if (!sessions || !chatManager || !keybindings) return;
  keybindings.use(
    "chat",
    {
      releaseTools: {
        label: "Release Pending Tools",
        key: "mod+b",
        when: () => {
          const activeId = sessions.activeId.value;
          return (
            !!activeId &&
            (chatManager.scope(activeId).getOptional(UiToolCallService)?.releasableCallIds.value.length ?? 0) > 0
          );
        },
        run: () => {
          const activeId = sessions.activeId.value;
          if (!activeId) return false;
          const sessionToolCall = chatManager.scope(activeId).getOptional(UiToolCallService);
          if (!sessionToolCall || sessionToolCall.releasableCallIds.value.length === 0) return false;
          void sessionToolCall.releaseAll();
        },
      },
    },
    { category: "Chat" },
  );
});

export const useChatWelcomeView = defineSetup(() => {
  inject(UiTabsService).hooks.primaryView.use(
    (_target, next) =>
      next() ?? {
        title: "Welcome",
        icon: "i-codicon-sparkle",
        component: ChatWelcomeHost,
      },
  );
});

export const useChatTabRenderer = defineSetup(() => {
  inject(UiTabsService).useRenderer({
    descriptor: ChatTabDescriptor,
    component: ChatPanel,
    icon: "i-codicon-chat-sparkle",
  });
});

export const useChatPrimaryView = defineSetup(() => {
  const sessions = optionalInject(UiSessionManagerService);
  const titles = optionalInject(UiSessionTitleService);
  if (!sessions || !titles) return;
  inject(UiTabsService).hooks.primaryView.use(
    (target, next) => resolveChatPrimaryView(target, sessions, titles) ?? next(),
  );
});

export const useChatTabTitleSync = defineSetup(() => {
  const sessions = optionalInject(UiSessionManagerService);
  const digests = optionalInject(UiSessionDigestService);
  const titles = optionalInject(UiSessionTitleService);
  if (!sessions || !digests || !titles) return;
  syncChatTabTitles(sessions, digests, titles, inject(UiTabsService));
});

export const useChatStartupRestore = defineSetup(() => {
  const sessions = optionalInject(UiSessionManagerService);
  if (!sessions) return;
  restoreActiveSessionPrimary(sessions, inject(UiTabsService));
});

export const useChatWorkspaceSync = defineSetup(() => {
  const sessions = optionalInject(UiSessionManagerService);
  const digests = optionalInject(UiSessionDigestService);
  const workspaces = optionalInject(UiWorkspaceManagerService);
  if (!sessions || !digests || !workspaces) return;
  syncWorkspaceFromPrimary(sessions, digests, workspaces, inject(UiTabsService));
});

export const useSessionWorkspaceRoots = defineSetup(() => {
  const sessions = optionalInject(UiSessionManagerService);
  const digests = optionalInject(UiSessionDigestService);
  const workspaces = optionalInject(UiWorkspaceManagerService);
  if (!sessions || !digests || !workspaces) return;
  workspaces.hooks.activeContext.use((_input, next) => {
    const current = sessions.current.value;
    if (!current) return next();
    return {
      id: current.id,
      workspaceId: digests.workspaceId(current.id),
      roots: digests.get(current.id).get(workspaceRootsField),
    };
  });
});

export const useChatSlashCommands = defineSetup(() => {
  const sessions = optionalInject(UiSessionManagerService);
  const digests = optionalInject(UiSessionDigestService);
  const titles = optionalInject(UiSessionTitleService);
  const chatManager = optionalInject(UiChatManagerService);
  if (!sessions || !digests || !titles || !chatManager) return;
  const launcher = optionalInject(UiSessionLauncherService);
  const tabs = inject(UiTabsService);
  const modelSelection = optionalInject(UiModelSelectionService);
  chatManager.hooks.setupChat.use((chat, next) => {
    useSetup(() => {
      registerChatSlashCommands(chat, sessions, digests, titles, launcher, tabs, modelSelection);
    });
    next();
  });
});

export const useChatSessionOpenTabHook = defineSetup(() => {
  const sessions = optionalInject(UiSessionManagerService);
  const titles = optionalInject(UiSessionTitleService);
  if (!sessions || !titles) return;
  const tabs = inject(UiTabsService);
  sessions.hooks.openTab.use((id, next) => {
    if (next() === true) return true;
    openChatTab(tabs, titles, { id, title: titles.title(id) });
    return true;
  });
});

export const useChatSessionOpenHook = defineSetup(() => {
  const sessions = optionalInject(UiSessionManagerService);
  const digests = optionalInject(UiSessionDigestService);
  if (!sessions || !digests) return;
  const tabs = inject(UiTabsService);
  const workspaces = optionalInject(UiWorkspaceManagerService);
  sessions.hooks.open.use((id, next) => {
    if (next() === true) return true;
    sessions.activeId.value = id;
    if (workspaces) workspaces.activeWorkspaceId.value = digests.workspaceId(id);
    tabs.openPrimary("session", id);
    return true;
  });
});

export const useChatSidechatCleanup = defineSetup(() => {
  const sessions = optionalInject(UiSessionManagerService);
  if (!sessions) return;
  watchSidechatTabsOnPrimaryChange(sessions, inject(UiTabsService));
});

export const useChatSessionRemoveHook = defineSetup(() => {
  const sessions = optionalInject(UiSessionManagerService);
  if (!sessions) return;
  const tabs = inject(UiTabsService);
  const workspaces = optionalInject(UiWorkspaceManagerService);
  sessions.hooks.remove.use((id, next) => {
    cleanupRemovedSessionViews(id, sessions, tabs, workspaces);
    next();
  });
});

export const useChatSessionArchiveHook = defineSetup(() => {
  const sessions = optionalInject(UiSessionManagerService);
  const archiveService = optionalInject(UiSessionArchiveService);
  if (!sessions || !archiveService) return;
  const tabs = inject(UiTabsService);
  const workspaces = optionalInject(UiWorkspaceManagerService);
  archiveService.hooks.archive.use((id, next) => {
    cleanupRemovedSessionViews(brand<SessionId>(id), sessions, tabs, workspaces);
    next();
  });
});

export const useConversationStatusBar = defineSetup(() => {
  inject(UiStatusBarService).useItem({
    id: "core:run-status",
    name: "Conversation Activity",
    alignment: "right",
    component: ConversationStatus,
  });
});

export const useChatEmptyWorkspaceContext = defineSetup(() => {
  ChatEmptyContextSlot.use(ChatEmptyWorkspaceContext);
});
