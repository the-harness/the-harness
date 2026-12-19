import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { computed, onScopeDispose, shallowReactive, type ComputedRef } from "vue";
import { CodexPlanRpcContract, CodexPlanStateSyncContract } from "../contract.ts";
import type { CodexCollaborationMode } from "../service.ts";

export interface UiCodexPlanSession {
  readonly sessionId: SessionId;
  readonly mode: ComputedRef<CodexCollaborationMode | undefined>;
  setMode(mode: CodexCollaborationMode): Promise<void>;
}

export class UiCodexPlanService {
  private readonly chatManager = inject(UiChatManagerService);
  private readonly sessionsService = inject(UiSessionManagerService);
  private readonly sessionMap = shallowReactive(new Map<SessionId, UiCodexPlanSession>());

  readonly currentSession: ComputedRef<UiCodexPlanSession | undefined> = computed(() => {
    const id = this.sessionsService.current.value?.id;
    return id ? this.sessionMap.get(id) : undefined;
  });

  constructor() {
    this.chatManager.hooks.setupChat.use((chat, next) => {
      this.mountSession(chat);
      next();
    });
  }

  forSession(sessionId: SessionId): UiCodexPlanSession | undefined {
    return this.sessionMap.get(sessionId);
  }

  private mountSession(chat: { readonly sessionId: SessionId }): void {
    const stateSync = inject(StateSyncClientService);
    const rpc = inject(RpcClientService);
    const planSync = stateSync.use(CodexPlanStateSyncContract);
    const planRpc = rpc.use(CodexPlanRpcContract);

    const session: UiCodexPlanSession = {
      sessionId: chat.sessionId,
      mode: computed(() => planSync.mode.value),
      setMode: async (mode) => {
        await planRpc.setMode({ mode });
      },
    };

    this.sessionMap.set(chat.sessionId, session);
    onScopeDispose(() => {
      if (this.sessionMap.get(chat.sessionId) === session) {
        this.sessionMap.delete(chat.sessionId);
      }
    });
  }
}
