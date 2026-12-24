import { UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import { inject, optionalInject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed, type ComputedRef } from "vue";
import { KimiGoalRpcContract, KimiGoalStateSyncContract } from "../contract.ts";
import type { GoalSnapshot } from "../types.ts";

export class UiKimiGoalService {
  private readonly composer = inject(UiComposerService);
  private readonly slashCommands = inject(UiSlashCommandsService);
  private readonly notifications = optionalInject(UiNotificationService);
  private readonly goalSync = inject(StateSyncClientService).use(KimiGoalStateSyncContract);
  private readonly goalRpc = inject(RpcClientService).use(KimiGoalRpcContract);

  readonly goal: ComputedRef<GoalSnapshot | null> = computed(
    () => this.goalSync.goal.value ?? null,
  );

  constructor() {
    this.slashCommands.hooks.collect.use((_, nextCommands) => [
      ...nextCommands(),
      {
        name: "goal",
        description: "Manage or start an autonomous goal",
        argumentHint: "[status|pause|resume|cancel|<objective>]",
        execute: async (args) => {
          const trimmed = args?.trim() ?? "";
          const lower = trimmed.toLowerCase();
          this.composer.draft.value = withDraftText(this.composer.draft.value, "");
          if (trimmed.length === 0 || lower === "status") {
            const g = this.goal.value;
            this.notifications?.notify(
              g
                ? `Goal (${g.status}): ${g.objective} (${g.turnsUsed} turns)`
                : "No active goal. Use /goal <objective> to start.",
            );
            return;
          }
          if (lower === "pause") {
            await this.pauseGoal("Paused by user");
            this.notifications?.notify("Goal paused");
            return;
          }
          if (lower === "resume") {
            await this.resumeGoal();
            this.notifications?.notify("Goal resumed");
            return;
          }
          if (lower === "cancel" || lower === "stop") {
            await this.cancelGoal("Cancelled by user");
            this.notifications?.notify("Goal cancelled");
            return;
          }
          await this.composer.send([TextBlock.create({ text: trimmed })]);
        },
      },
    ]);
  }

  pauseGoal(reason?: string): Promise<GoalSnapshot | null> {
    return this.goalRpc.pause({ reason });
  }

  resumeGoal(): Promise<GoalSnapshot | null> {
    return this.goalRpc.resume({});
  }

  cancelGoal(reason?: string): Promise<GoalSnapshot | null> {
    return this.goalRpc.cancel({ reason });
  }
}
