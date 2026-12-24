import type { ChatMessagesPage } from "@harness/chat-transcript/types";
import { UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import { inject, optionalInject } from "@harness/di";
import type { KimiSubagentId } from "@harness/kimi-subagent";
import {
  KimiSubagentRpcContract,
  KimiSubagentStateSyncContract,
} from "@harness/kimi-subagent/contract";
import type {
  KimiSubagentSnapshot,
  KimiTaskSummary,
} from "@harness/kimi-subagent/types";
import { TextBlock, type ToolCallId } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiPanelService } from "@harness/ui-panel";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { UiTabsService } from "@harness/ui-tabs";
import { computed, watchEffect, type ComputedRef } from "vue";
import {
  KimiSwarmRpcContract,
  KimiSwarmStateSyncContract,
} from "../contract.ts";
import type {
  SwarmModeState,
  SwarmRunSnapshot,
} from "../types.ts";
import { openSubagentInspectorTab } from "./tabs/SubagentInspectorTab.ts";

const DEFAULT_SWARM_MODE: SwarmModeState = { active: false, trigger: null, reminderDelivered: false };

export class UiKimiSwarmSessionService {
  private readonly composer = inject(UiComposerService);
  private readonly slashCommands = inject(UiSlashCommandsService);
  private readonly notifications = optionalInject(UiNotificationService);
  private readonly uiSwarm = optionalInject(UiKimiSwarmService);
  private readonly subagentSync = inject(StateSyncClientService).use(KimiSubagentStateSyncContract);
  private readonly swarmSync = inject(StateSyncClientService).use(KimiSwarmStateSyncContract);
  private readonly subagentRpc = inject(RpcClientService).use(KimiSubagentRpcContract);
  private readonly swarmRpc = inject(RpcClientService).use(KimiSwarmRpcContract);

  readonly agents: ComputedRef<Readonly<Record<string, KimiSubagentSnapshot>>> = computed(
    () => this.subagentSync.agents.value ?? {},
  );
  readonly tasks: ComputedRef<readonly KimiTaskSummary[]> = computed(
    () => this.subagentSync.tasks.value ?? [],
  );
  readonly swarmMode: ComputedRef<SwarmModeState> = computed(
    () => this.swarmSync.mode.value ?? DEFAULT_SWARM_MODE,
  );
  readonly swarmRuns: ComputedRef<Readonly<Record<string, SwarmRunSnapshot>>> = computed(
    () => this.swarmSync.runs.value ?? {},
  );

  constructor(readonly sessionId: SessionId) {
    this.slashCommands.hooks.collect.use((_, nextCommands) => [
      ...nextCommands(),
      {
        name: "tasks",
        description: "Open the background tasks panel",
        execute: () => {
          this.uiSwarm?.openTasksPanel();
          this.composer.draft.value = withDraftText(this.composer.draft.value, "");
        },
      },
      {
        name: "swarm",
        description: "Toggle Swarm mode or launch a swarm task",
        argumentHint: "[on|off|<task>]",
        execute: async (args) => {
          const trimmed = args?.trim() ?? "";
          const lower = trimmed.toLowerCase();
          this.composer.draft.value = withDraftText(this.composer.draft.value, "");
          if (trimmed.length === 0 || lower === "on" || lower === "off") {
            const nextActive =
              lower === "on" ? true : lower === "off" ? false : !this.swarmMode.value.active;
            await this.setSwarmMode(nextActive);
            this.notifications?.notify(nextActive ? "Swarm mode activated" : "Swarm mode deactivated");
            return;
          }
          await this.setSwarmMode(true);
          await this.composer.send([TextBlock.create({ text: trimmed })]);
        },
      },
    ]);
  }

  loadSubagentMessages(
    agentId: KimiSubagentId,
    options?: { readonly before?: number; readonly limit?: number },
  ): Promise<ChatMessagesPage> {
    return this.subagentRpc.loadMessages({
      agentId,
      before: options?.before,
      limit: options?.limit,
    });
  }

  stopSubagent(agentId: KimiSubagentId, reason?: string): Promise<boolean> {
    return this.subagentRpc.stop({ agentId, reason });
  }

  detachForeground(target?: {
    readonly toolCallId?: ToolCallId;
    readonly agentId?: KimiSubagentId;
  }): Promise<number> {
    return this.subagentRpc.detach(target ?? {});
  }

  stopTask(taskId: string, reason?: string): Promise<boolean> {
    return this.subagentRpc.stopTask({ taskId, reason });
  }

  sendSubagentMessage(agentId: KimiSubagentId, text: string): Promise<boolean> {
    return this.subagentRpc.sendMessage({ agentId, text });
  }

  setSwarmMode(active: boolean): Promise<SwarmModeState> {
    return this.swarmRpc.setMode({ active, trigger: "command" });
  }

  abortSwarm(toolCallId: ToolCallId): Promise<boolean> {
    return this.swarmRpc.abortSwarm({ toolCallId });
  }
}

export class UiKimiSwarmService {
  private readonly chatManager = inject(UiChatManagerService);
  private readonly sessionsService = inject(UiSessionManagerService);
  private readonly tabs = inject(UiTabsService);
  private readonly bottomPanel = optionalInject(UiPanelService);
  private readonly statusBar = optionalInject(UiStatusBarService);

  readonly currentSession: ComputedRef<UiKimiSwarmSessionService | undefined> = computed(() => {
    const id = this.sessionsService.current.value?.id;
    return id ? this.forSession(id) : undefined;
  });

  constructor() {
    this.mountStatusBar();
  }

  forSession(sessionId: SessionId): UiKimiSwarmSessionService | undefined {
    if (!this.sessionsService.sessions.value.some((s) => s.id === sessionId)) {
      return undefined;
    }
    return this.chatManager.scope(sessionId).getOptional(UiKimiSwarmSessionService);
  }

  openInspector(sessionId: SessionId, agentId: KimiSubagentId, title?: string): void {
    this.forSession(sessionId);
    openSubagentInspectorTab(this.tabs, {
      sessionId,
      agentId,
      title,
    });
  }

  openTasksPanel(): void {
    this.bottomPanel?.open("kimi-tasks");
  }

  toggleMode(): void {
    const session = this.currentSession.value;
    if (!session) return;
    void session.setSwarmMode(!session.swarmMode.value.active);
  }

  private mountStatusBar(): void {
    if (!this.statusBar) return;
    const modeItem = this.statusBar.useItem({
      id: "kimi-swarm.mode",
      alignment: "right",
      priority: 40,
    });
    const tasksItem = this.statusBar.useItem({
      id: "kimi-swarm.tasks",
      alignment: "right",
      priority: 39,
    });
    tasksItem.command = "kimi.openTasks";

    watchEffect(() => {
      const s = this.currentSession.value;
      if (!s) {
        modeItem.visible = false;
        tasksItem.visible = false;
        return;
      }

      if (s.swarmMode.value.active) {
        modeItem.visible = true;
        modeItem.text = "$(hubot) swarm";
        modeItem.command = "kimi.toggleSwarm";
        modeItem.tooltip = "Agent Swarm mode active — click to exit (/swarm off)";
      } else {
        modeItem.visible = false;
      }

      const runningTasks = s.tasks.value.filter((t) => t.status === "running");
      if (runningTasks.length > 0) {
        const agentCount = runningTasks.filter((t) => t.kind === "agent").length;
        const label =
          agentCount > 0
            ? `${String(agentCount)} ${agentCount === 1 ? "agent" : "agents"} running`
            : `${String(runningTasks.length)} ${runningTasks.length === 1 ? "task" : "tasks"} running`;
        tasksItem.visible = true;
        tasksItem.text = `$(sync~spin) ${label}`;
        tasksItem.tooltip = "Click to open Agent Tasks panel (/tasks)";
      } else {
        tasksItem.visible = false;
      }
    });
  }
}
