import { watch } from "vue";
import { defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiSkillsService } from "@harness/skills/ui";
import { UiSlashCommandsService, type UiSlashCommand } from "@harness/slash-commands/ui";
import { ChatPanel } from "@harness/ui-chat";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiComposerService, withDraftText } from "@harness/ui-composer";
import { UiSessionArchiveService } from "@harness/session-archive/ui";
import { UiSessionsService, type SessionView } from "@harness/ui-sessions";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import ChatWelcomeHost from "./components/ChatWelcomeHost.vue";
import { UiChatWorkbenchService } from "./menus.ts";
import WorkbenchChatPanel from "./panels/WorkbenchChatPanel.vue";
import { ChatTabDescriptor } from "./tabs/ChatTab.ts";

function isSessionDescendant(
  sessions: readonly SessionView[],
  candidateId: string,
  ancestorId: string,
): boolean {
  if (candidateId === ancestorId) return true;
  const byId = new Map(sessions.map((item) => [item.id, item]));
  let current = byId.get(candidateId);
  const visited = new Set<string>();
  while (current?.parentId && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.parentId === ancestorId) return true;
    current = byId.get(current.parentId);
  }
  return false;
}

export const useChatWorkbench = defineSetup(() => {
  useServices([UiChatWorkbenchService]);
  const chatWorkbench = inject(UiChatWorkbenchService);
  const workbench = inject(UiWorkbenchService);
  const tabs = inject(UiTabsService);
  const sessions = optionalInject(UiSessionsService);
  const archiveService = optionalInject(UiSessionArchiveService);
  const workspaces = optionalInject(UiWorkspaceService);
  const chatManager = optionalInject(UiChatManagerService);
  const modelSelection = optionalInject(UiModelSelectionService);

  workbench.usePrimary({
    id: "welcome",
    priority: 0,
    resolve: () => ({
      title: "Welcome",
      icon: "i-codicon-sparkle",
      component: ChatWelcomeHost,
    }),
  });

  tabs.useRenderer({
    descriptor: ChatTabDescriptor,
    component: ChatPanel,
    icon: "i-codicon-chat-sparkle",
    location: "within",
  });

  if (sessions && chatManager) {
    const knownSessionWorkspace = new Map<string, string>();
    watch(
      () => sessions.sessions.value,
      (list) => {
        for (const item of list) {
          knownSessionWorkspace.set(item.id, item.workspaceId);
        }
      },
      { immediate: true },
    );

    workbench.usePrimary({
      id: "chat",
      priority: 20,
      resolve: (target) => {
        if (target?.kind !== "session" || !target.id) return undefined;
        const session = sessions.sessions.value.find((item) => item.id === target.id);
        if (!session && sessions.activeId.value !== target.id) return undefined;
        return {
          title: session?.title || "Chat",
          icon: "i-codicon-chat-sparkle",
          component: WorkbenchChatPanel,
          props: { sessionId: target.id },
        };
      },
    });

    // Restore persisted active session into the primary view on startup.
    let initializedFromSession = false;
    watch(
      () => sessions.current.value?.id,
      (id) => {
        if (initializedFromSession || !id || workbench.primaryTarget.value !== undefined) return;
        initializedFromSession = true;
        workbench.primaryTarget.value = { kind: "session", id };
      },
      { immediate: true },
    );

    chatManager.hooks.setupChat.use((chat, next) => {
      const composer = inject(UiComposerService);
      const slashCommands = inject(UiSlashCommandsService);
      const skills = inject(UiSkillsService);

      slashCommands.hooks.collect.use((_, nextCommands) => {
        const builtins: UiSlashCommand[] = [
          {
            name: "new",
            description: "Start a new conversation",
            execute: () => {
              const source = sessions.sessions.value.find(({ id }) => id === chat.sessionId);
              if (!source) return;
              const id = sessions.openDraft(source.workspaceId);
              workbench.openPrimary("session", id);
            },
          },
          {
            name: "clear",
            description: "Clear the composer input",
            execute: () => {
              composer.draft.value = withDraftText(composer.draft.value, "");
            },
          },
          {
            name: "abort",
            description: "Abort the current run",
            execute: () => {
              chat.abort();
            },
          },
          {
            name: "model",
            description: "Switch the active model",
            requiresArgs: true,
            argumentHint: "<model-id>",
            execute: (args) => {
              const id = args?.trim();
              if (id && modelSelection) modelSelection.forSession(chat.sessionId).model.value = id;
            },
          },
          {
            name: "title",
            description: "Rename the current session",
            requiresArgs: true,
            argumentHint: "<title>",
            execute: (args) => {
              const title = args?.trim();
              if (title) sessions.renameSession(chat.sessionId, title);
            },
          },
        ];
        const skillCommands: UiSlashCommand[] = skills.skills.value.map((skill) => ({
          name: skill.name,
          description: skill.description,
          argumentHint: "[args]",
          execute: async (args) => {
            const prompt = await skills.expand(skill.name, args);
            if (prompt) await composer.send([TextBlock.create({ text: prompt })]);
          },
        }));
        return [...builtins, ...skillCommands, ...nextCommands()];
      });
      next();
    });

    chatWorkbench.openAnchor = sessions.hooks.open.use((item) => {
      sessions.activeId.value = item.id;
      if (workspaces) workspaces.activeWorkspaceId.value = item.workspaceId;
      workbench.openPrimary("session", item.id);
    });

    // When leaving a root session, close sidechat tabs that do not belong to the new root.
    watch(
      () => workbench.primaryTarget.value,
      (nextTarget) => {
        const nextRootId = nextTarget?.kind === "session" ? nextTarget.id : undefined;
        const list = sessions.sessions.value;
        for (const tab of [...tabs.tabs.values()]) {
          if (!(tab.descriptor instanceof ChatTabDescriptor) || !tab.descriptor.sidechat) continue;
          if (!nextRootId || !isSessionDescendant(list, tab.descriptor.sessionId, nextRootId)) {
            tabs.close(tab.tabId);
          }
        }
      },
    );

    const onSessionRemoved = (removedId: string) => {
      for (const tab of [...tabs.tabs.values()]) {
        if (tab.descriptor instanceof ChatTabDescriptor && tab.descriptor.sessionId === removedId) {
          tabs.close(tab.tabId);
        }
      }
      const target = workbench.primaryTarget.value;
      if (target?.kind === "session" && target.id === removedId) {
        const workspaceId = knownSessionWorkspace.get(removedId);
        if (workspaceId && workspaces?.getWorkspace(workspaceId)) {
          workbench.openPrimary("workspace", workspaceId);
        } else {
          workbench.clearPrimary();
        }
      }
    };

    sessions.hooks.remove.use((id, next) => {
      onSessionRemoved(id);
      next();
    });

    if (archiveService) {
      archiveService.hooks.archive.use((id, next) => {
        onSessionRemoved(id);
        next();
      });
    }
  }
});
