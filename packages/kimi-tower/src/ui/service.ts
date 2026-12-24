import { UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import { inject, optionalInject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed, type ComputedRef } from "vue";
import { KimiTowerRpcContract, KimiTowerStateSyncContract } from "../contract.ts";
import type { TowerModeState } from "../types.ts";

const DEFAULT_TOWER_MODE: TowerModeState = {
  active: false,
  initialized: false,
  missionCount: 0,
  activeWorkers: 0,
  unreadInbox: 0,
};

export class UiKimiTowerService {
  private readonly composer = inject(UiComposerService);
  private readonly slashCommands = inject(UiSlashCommandsService);
  private readonly notifications = optionalInject(UiNotificationService);
  private readonly towerSync = inject(StateSyncClientService).use(KimiTowerStateSyncContract);
  private readonly towerRpc = inject(RpcClientService).use(KimiTowerRpcContract);

  readonly towerMode: ComputedRef<TowerModeState> = computed(
    () => this.towerSync.mode.value ?? DEFAULT_TOWER_MODE,
  );

  constructor() {
    this.slashCommands.hooks.collect.use((_, nextCommands) => [
      ...nextCommands(),
      {
        name: "tower",
        description: "Toggle Tower mode for this session",
        argumentHint: "[on|off|status|teardown|base]",
        execute: async (args) => {
          const trimmed = args?.trim() ?? "";
          const lower = trimmed.toLowerCase();
          if (lower === "status") {
            this.composer.draft.value = withDraftText(this.composer.draft.value, "");
            await this.composer.send([TextBlock.create({ text: "Show the current tower status using TowerStatus." })]);
            return;
          }
          if (lower === "teardown") {
            this.composer.draft.value = withDraftText(this.composer.draft.value, "");
            await this.composer.send([TextBlock.create({ text: "Tear down the tower session and clean up any active worktrees." })]);
            return;
          }
          const nextActive = lower !== "off";
          const base = trimmed.length > 0 && lower !== "on" && lower !== "off" ? trimmed : undefined;
          this.composer.draft.value = withDraftText(this.composer.draft.value, "");
          await this.setTowerMode(nextActive, base);
          this.notifications?.notify(
            nextActive
              ? base
                ? `Tower mode activated on base '${base}'`
                : "Tower mode activated"
              : "Tower mode deactivated",
          );
        },
      },
    ]);
  }

  setTowerMode(active: boolean, base?: string): Promise<TowerModeState> {
    return this.towerRpc.setMode({ active, base });
  }

  getTowerStatus(): Promise<string> {
    return this.towerRpc.status();
  }

  toggleMode(): void {
    void this.setTowerMode(!this.towerMode.value.active);
  }
}
