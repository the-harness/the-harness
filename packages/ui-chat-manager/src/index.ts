import { StateSyncClientService } from "@harness/state-sync";
import { createDescriptor, CurrentScope, inject, optionalInject, type Scope } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import type { SessionId } from "@harness/session-manager/types";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { RpcClientService } from "@harness/rpc";
import { UiSessionArchiveService } from "@harness/session-archive/ui";
import { UiSessionStatusService } from "@harness/session-status/ui";
import { UiSkillsService } from "@harness/skills/ui";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { StreamClientService } from "@harness/stream";
import { UiToolCallService } from "@harness/tool-call/ui";
import { TransportClient } from "@harness/transport";
import { UiChatControlService } from "@harness/chat-control/ui";
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { UiComposerService } from "@harness/chat-composer/ui";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { UiComposerHistoryService } from "@harness/ui-composer-history";
import { UiSessionsService } from "@harness/ui-sessions";
import {
  onScopeDispose,
  shallowReactive,
  watch,
} from "vue";

// Extensible setup hooks for each chat's UI scope.
export interface UiChatManagerHooks {
  readonly setupChat: HookSlot<{ readonly sessionId: SessionId }>;
}

export class UiChatManagerService {
  readonly hooks: UiChatManagerHooks = { setupChat: new HookSlot() };

  private readonly currentScope = inject(CurrentScope);
  private readonly sessions = inject(UiSessionsService);
  private readonly sessionStatus = optionalInject(UiSessionStatusService);
  private readonly transport = inject(TransportClient);
  private readonly agents = shallowReactive(new Map<SessionId, Scope>());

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
      this.sessionStatus?.acknowledge(activeId);
    });

    if (typeof document !== "undefined") {
      const onVisibilityChange = () => {
        const activeId = this.sessions.activeId.value;
        if (document.visibilityState === "visible" && activeId) {
          this.sessionStatus?.acknowledge(activeId);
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
              return !!activeId && this.scope(activeId).get(UiToolCallService).releasableCallIds.value.length > 0;
            },
            run: () => {
              const activeId = this.sessions.activeId.value;
              if (!activeId) return false;
              const sessionToolCall = this.scope(activeId).get(UiToolCallService);
              if (sessionToolCall.releasableCallIds.value.length === 0) return false;
              void sessionToolCall.releaseAll();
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

  scope(sessionId: SessionId): Scope {
    return this.agentScope(sessionId);
  }

  isRunning(sessionId?: SessionId): boolean {
    if (sessionId !== undefined) {
      return this.agents.get(sessionId)?.get(UiChatControlService).isRunning.value ?? false;
    }
    for (const scope of this.agents.values()) {
      if (scope.get(UiChatControlService).isRunning.value) return true;
    }
    return false;
  }

  dispose(sessionId: SessionId): void {
    const scope = this.agents.get(sessionId);
    if (scope === undefined) return;
    scope.dispose();
    this.agents.delete(sessionId);
  }

  private agentScope(sessionId: SessionId): Scope {
    const existing = this.agents.get(sessionId);
    if (existing !== undefined) return existing;

    const scope = this.currentScope.createChild({ id: `chat:${sessionId}` });
    scope.provide(TransportClient, this.transport.childScope(sessionId));
    scope.provide(RpcClientService, createDescriptor(RpcClientService));
    scope.provide(StreamClientService, createDescriptor(StreamClientService));
    scope.provide(StateSyncClientService, createDescriptor(StateSyncClientService));
    scope.provide(UiChatControlService, createDescriptor(UiChatControlService));
    scope.provide(UiChatTranscriptService, createDescriptor(UiChatTranscriptService));
    scope.provide(UiSkillsService, createDescriptor(UiSkillsService));
    scope.provide(UiSlashCommandsService, createDescriptor(UiSlashCommandsService));
    scope.provide(UiChatQueueService, createDescriptor(UiChatQueueService));
    scope.provide(UiComposerService, createDescriptor(UiComposerService, sessionId));
    scope.provide(UiComposerHistoryService, createDescriptor(UiComposerHistoryService));
    scope.provide(UiToolCallService, createDescriptor(UiToolCallService));
    this.agents.set(sessionId, scope);
    scope.setup(() => this.hooks.setupChat.run({ sessionId }));
    return scope;
  }
}
