import { StateSyncClientService } from "@harness/state-sync";
import { createDescriptor, CurrentScope, inject, optionalInject, type Scope } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { RpcClientService } from "@harness/rpc";
import { UiSessionArchiveService } from "@harness/session-archive/ui";
import { UiSkillsService } from "@harness/skills/ui";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { StreamClientService } from "@harness/stream";
import { scopedTransport, Transport } from "@harness/transport";
import { UiChatService } from "@harness/chat-session/ui";
import { UiChatTranscriptService } from "@harness/ui-chat-transcript";
import { UiComposerService } from "@harness/ui-composer";
import { UiComposerHistoryService } from "@harness/ui-composer-history";
import { UiSessionsService } from "@harness/ui-sessions";
import {
  onScopeDispose,
  shallowReactive,
  watch,
} from "vue";

// Extensible setup hooks for each chat's UI scope.
export interface UiChatManagerHooks {
  readonly setupChat: HookSlot<UiChatService>;
}

export class UiChatManagerService {
  readonly hooks: UiChatManagerHooks = { setupChat: new HookSlot<UiChatService>() };

  private readonly currentScope = inject(CurrentScope);
  private readonly sessions = inject(UiSessionsService);
  private readonly transport = inject(Transport);
  private readonly agents = shallowReactive(new Map<string, Scope>());

  constructor() {
    this.sessions.hooks.remove.use((id, next) => {
      this.dispose(id);
      next();
    });

    optionalInject(UiSessionArchiveService)?.hooks.archive.use((id, next) => {
      this.dispose(id);
      next();
    });

    watch(this.sessions.activeId, (activeId) => {
      if (!activeId) return;
      this.get(activeId).acknowledgeStatus();
    });

    if (typeof document !== "undefined") {
      const onVisibilityChange = () => {
        if (document.visibilityState === "visible" && this.sessions.activeId.value) {
          this.get(this.sessions.activeId.value).acknowledgeStatus();
        }
      };
      document.addEventListener("visibilitychange", onVisibilityChange);
      onScopeDispose(() => {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      });
    }

    const keybindings = optionalInject(UiKeybindingsService);
    if (keybindings) {
      keybindings.use(
        "chat",
        {
          releaseTools: {
            label: "Release Pending Tools",
            key: "mod+b",
            when: () => {
              const activeId = this.sessions.activeId.value;
              return !!activeId && this.get(activeId).releasableCallIds.value.length > 0;
            },
            run: () => {
              const activeId = this.sessions.activeId.value;
              if (!activeId) return false;
              const chat = this.get(activeId);
              if (chat.releasableCallIds.value.length === 0) return false;
              void chat.releaseAllTools();
            },
          },
        },
        { category: "Chat" },
      );
    }

    onScopeDispose(() => {
      for (const id of [...this.agents.keys()]) {
        this.dispose(id);
      }
    });
  }

  get(sessionId: string): UiChatService {
    return this.agentScope(sessionId).get(UiChatService);
  }

  transcript(sessionId: string): UiChatTranscriptService {
    return this.agentScope(sessionId).get(UiChatTranscriptService);
  }

  composer(sessionId: string): UiComposerService {
    return this.agentScope(sessionId).get(UiComposerService);
  }

  slashCommands(sessionId: string): UiSlashCommandsService {
    return this.agentScope(sessionId).get(UiSlashCommandsService);
  }

  composerHistory(sessionId: string): UiComposerHistoryService {
    return this.agentScope(sessionId).get(UiComposerHistoryService);
  }

  isRunning(sessionId?: string): boolean {
    if (sessionId !== undefined) {
      return this.agents.get(sessionId)?.get(UiChatService).isRunning() ?? false;
    }
    for (const scope of this.agents.values()) {
      if (scope.get(UiChatService).isRunning()) return true;
    }
    return false;
  }

  dispose(sessionId: string): void {
    const scope = this.agents.get(sessionId);
    if (scope === undefined) return;
    scope.dispose();
    this.agents.delete(sessionId);
  }

  private agentScope(sessionId: string): Scope {
    const existing = this.agents.get(sessionId);
    if (existing !== undefined) return existing;

    const scope = this.currentScope.createChild({ id: `chat:${sessionId}` });
    scope.provide(Transport, scopedTransport(sessionId, this.transport));
    scope.provide(RpcClientService, createDescriptor(RpcClientService));
    scope.provide(StreamClientService, createDescriptor(StreamClientService));
    scope.provide(StateSyncClientService, createDescriptor(StateSyncClientService));
    scope.provide(UiChatTranscriptService, createDescriptor(UiChatTranscriptService));
    scope.provide(UiChatService, createDescriptor(UiChatService, sessionId));
    scope.provide(UiSkillsService, createDescriptor(UiSkillsService));
    scope.provide(UiSlashCommandsService, createDescriptor(UiSlashCommandsService));
    scope.provide(UiComposerService, createDescriptor(UiComposerService));
    scope.provide(UiComposerHistoryService, createDescriptor(UiComposerHistoryService));
    this.agents.set(sessionId, scope);
    scope.setup(() => this.hooks.setupChat.run(scope.get(UiChatService)));
    return scope;
  }
}
