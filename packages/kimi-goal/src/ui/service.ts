import { inject, optionalInject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { KimiGoalRpcContract, KimiGoalStateSyncContract } from "../contract.ts";
import type { GoalSnapshot } from "../types.ts";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed, onScopeDispose, shallowReactive, type ComputedRef } from "vue";

export interface UiKimiGoalSession {
  readonly sessionId: SessionId;
  readonly goal: ComputedRef<GoalSnapshot | null>;
  pauseGoal(reason?: string): Promise<GoalSnapshot | null>;
  resumeGoal(): Promise<GoalSnapshot | null>;
  cancelGoal(reason?: string): Promise<GoalSnapshot | null>;
}

export class UiKimiGoalService {
  private readonly chatManager = inject(UiChatManagerService);
  private readonly sessionsService = inject(UiSessionManagerService);
  private readonly notifications = optionalInject(UiNotificationService);
  private readonly sessionMap = shallowReactive(new Map<SessionId, UiKimiGoalSession>());

  readonly currentSession: ComputedRef<UiKimiGoalSession | undefined> = computed(() => {
    const id = this.sessionsService.current.value?.id;
    return id ? this.sessionMap.get(id) : undefined;
  });

  constructor() {
    this.chatManager.hooks.setupChat.use((chat, next) => {
      this.mountSession(chat);
      next();
    });
  }

  forSession(sessionId: SessionId): UiKimiGoalSession | undefined {
    const existing = this.sessionMap.get(sessionId);
    if (existing) return existing;
    if (this.sessionsService.sessions.value.some((s) => s.id === sessionId)) {
      this.chatManager.scope(sessionId);
      return this.sessionMap.get(sessionId);
    }
    return undefined;
  }

  private mountSession(chat: { readonly sessionId: SessionId }): void {
    const composer = inject(UiComposerService);
    const slashCommands = inject(UiSlashCommandsService);
    const stateSync = inject(StateSyncClientService);
    const rpc = inject(RpcClientService);

    const goalSync = stateSync.use(KimiGoalStateSyncContract);
    const goalRpc = rpc.use(KimiGoalRpcContract);

    const session: UiKimiGoalSession = {
      sessionId: chat.sessionId,
      goal: computed(() => goalSync.goal.value ?? null),
      pauseGoal: (reason) => goalRpc.pause({ reason }),
      resumeGoal: () => goalRpc.resume({}),
      cancelGoal: (reason) => goalRpc.cancel({ reason }),
    };

    this.sessionMap.set(chat.sessionId, session);
    onScopeDispose(() => {
      if (this.sessionMap.get(chat.sessionId) === session) {
        this.sessionMap.delete(chat.sessionId);
      }
    });

    slashCommands.hooks.collect.use((_, nextCommands) => [
      ...nextCommands(),
      {
        name: "goal",
        description: "Manage or start an autonomous goal",
        argumentHint: "[status|pause|resume|cancel|<objective>]",
        execute: async (args) => {
          const trimmed = args?.trim() ?? "";
          const lower = trimmed.toLowerCase();
          composer.draft.value = withDraftText(composer.draft.value, "");
          if (trimmed.length === 0 || lower === "status") {
            const g = session.goal.value;
            this.notifications?.notify(
              g
                ? `Goal (${g.status}): ${g.objective} (${g.turnsUsed} turns)`
                : "No active goal. Use /goal <objective> to start.",
            );
            return;
          }
          if (lower === "pause") {
            await session.pauseGoal("Paused by user");
            this.notifications?.notify("Goal paused");
            return;
          }
          if (lower === "resume") {
            await session.resumeGoal();
            this.notifications?.notify("Goal resumed");
            return;
          }
          if (lower === "cancel" || lower === "stop") {
            await session.cancelGoal("Cancelled by user");
            this.notifications?.notify("Goal cancelled");
            return;
          }
          await composer.send([TextBlock.create({ text: trimmed })]);
        },
      },
    ]);
  }
}
