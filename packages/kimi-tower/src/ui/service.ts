import { inject, optionalInject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { computed, onScopeDispose, shallowReactive, watchEffect, type ComputedRef } from "vue";
import { KimiTowerRpcContract, KimiTowerStateSyncContract } from "../contract.ts";
import type { TowerModeState } from "../types.ts";

export interface UiKimiTowerSessionState {
  readonly sessionId: SessionId;
  readonly towerMode: ComputedRef<TowerModeState>;
  setTowerMode(active: boolean, base?: string): Promise<TowerModeState>;
  getTowerStatus(): Promise<string>;
}

const DEFAULT_TOWER_MODE: TowerModeState = {
  active: false,
  initialized: false,
  missionCount: 0,
  activeWorkers: 0,
  unreadInbox: 0,
};

export class UiKimiTowerService {
  private readonly chatManager = inject(UiChatManagerService);
  private readonly sessionsService = inject(UiSessionManagerService);
  private readonly notifications = optionalInject(UiNotificationService);
  private readonly statusBar = optionalInject(UiStatusBarService);
  private readonly sessionMap = shallowReactive(new Map<SessionId, UiKimiTowerSessionState>());

  readonly currentSession: ComputedRef<UiKimiTowerSessionState | undefined> = computed(() => {
    const id = this.sessionsService.current.value?.id;
    return id ? this.sessionMap.get(id) : undefined;
  });

  constructor() {
    this.chatManager.hooks.setupChat.use((chat, next) => {
      this.mountSession(chat);
      next();
    });
    this.mountStatusBar();
  }

  forSession(sessionId: SessionId): UiKimiTowerSessionState | undefined {
    const existing = this.sessionMap.get(sessionId);
    if (existing) return existing;
    if (this.sessionsService.sessions.value.some((s) => s.id === sessionId)) {
      this.chatManager.scope(sessionId);
      return this.sessionMap.get(sessionId);
    }
    return undefined;
  }

  toggleMode(): void {
    const session = this.currentSession.value;
    if (!session) return;
    void session.setTowerMode(!session.towerMode.value.active);
  }

  private mountSession(chat: { readonly sessionId: SessionId }): void {
    const composer = inject(UiComposerService);
    const slashCommands = inject(UiSlashCommandsService);
    const stateSync = inject(StateSyncClientService);
    const rpc = inject(RpcClientService);
    const towerSync = stateSync.use(KimiTowerStateSyncContract);
    const towerRpc = rpc.use(KimiTowerRpcContract);

    const session: UiKimiTowerSessionState = {
      sessionId: chat.sessionId,
      towerMode: computed(() => towerSync.mode.value ?? DEFAULT_TOWER_MODE),
      setTowerMode: (active, base) => towerRpc.setMode({ active, base }),
      getTowerStatus: () => towerRpc.status(),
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
        name: "tower",
        description: "Toggle Tower mode for this session",
        argumentHint: "[on|off|status|teardown|base]",
        execute: async (args) => {
          const trimmed = args?.trim() ?? "";
          const lower = trimmed.toLowerCase();
          if (lower === "status") {
            composer.draft.value = withDraftText(composer.draft.value, "");
            await composer.send([TextBlock.create({ text: "Show the current tower status using TowerStatus." })]);
            return;
          }
          if (lower === "teardown") {
            composer.draft.value = withDraftText(composer.draft.value, "");
            await composer.send([TextBlock.create({ text: "Tear down the tower session and clean up any active worktrees." })]);
            return;
          }
          const nextActive = lower !== "off";
          const base = trimmed.length > 0 && lower !== "on" && lower !== "off" ? trimmed : undefined;
          composer.draft.value = withDraftText(composer.draft.value, "");
          await session.setTowerMode(nextActive, base);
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

  private mountStatusBar(): void {
    if (!this.statusBar) return;
    const modeItem = this.statusBar.useItem({
      id: "kimi-tower.mode",
      alignment: "right",
      priority: 41,
    });

    watchEffect(() => {
      const s = this.currentSession.value;
      if (!s || !s.towerMode.value.active) {
        modeItem.visible = false;
        return;
      }
      modeItem.visible = true;
      modeItem.text = "$(layers) tower";
      modeItem.command = "kimi.toggleTower";
      modeItem.tooltip = s.towerMode.value.base
        ? `Tower mode active (base: ${s.towerMode.value.base}) — click to exit`
        : "Tower mode active — click to exit";
    });
  }
}
