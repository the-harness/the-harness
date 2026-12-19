import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { computed, onScopeDispose, shallowReactive, type ComputedRef } from "vue";
import { KimiPlanRpcContract, KimiPlanStateSyncContract } from "../contract.ts";

export interface UiKimiPlanSession {
  readonly sessionId: SessionId;
  readonly active: ComputedRef<boolean | undefined>;
  setActive(active: boolean): Promise<void>;
}

export class UiKimiPlanService {
  private readonly chatManager = inject(UiChatManagerService);
  private readonly sessionsService = inject(UiSessionManagerService);
  private readonly sessionMap = shallowReactive(new Map<SessionId, UiKimiPlanSession>());

  readonly currentSession: ComputedRef<UiKimiPlanSession | undefined> = computed(() => {
    const id = this.sessionsService.current.value?.id;
    return id ? this.sessionMap.get(id) : undefined;
  });

  constructor() {
    this.chatManager.hooks.setupChat.use((chat, next) => {
      this.mountSession(chat);
      next();
    });
  }

  forSession(sessionId: SessionId): UiKimiPlanSession | undefined {
    return this.sessionMap.get(sessionId);
  }

  private mountSession(chat: { readonly sessionId: SessionId }): void {
    const stateSync = inject(StateSyncClientService);
    const rpc = inject(RpcClientService);
    const planSync = stateSync.use(KimiPlanStateSyncContract);
    const planRpc = rpc.use(KimiPlanRpcContract);

    const session: UiKimiPlanSession = {
      sessionId: chat.sessionId,
      active: computed(() => planSync.active.value),
      setActive: async (active) => {
        await planRpc.setActive({ active });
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
