import type { ChatMessagesPage } from "@harness/chat-transcript/types";
import { inject, optionalInject } from "@harness/di";
import type { KimiSubagentId } from "@harness/kimi-subagent";
import { TextBlock, type ToolCallId } from "@harness/llm";
import {
  KimiSubagentRpcContract,
  KimiSubagentStateSyncContract,
} from "@harness/kimi-subagent/contract";
import type {
  KimiSubagentSnapshot,
  KimiTaskSummary,
} from "@harness/kimi-subagent/types";
import {
  KimiSwarmRpcContract,
  KimiSwarmStateSyncContract,
} from "../contract.ts";
import type {
  SwarmModeState,
  SwarmRunSnapshot,
} from "../types.ts";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { UiTabsService } from "@harness/ui-tabs";
import { UiPanelService } from "@harness/ui-panel";
import { computed, onScopeDispose, shallowReactive, watchEffect, type ComputedRef } from "vue";
import { openSubagentInspectorTab } from "./tabs/SubagentInspectorTab.ts";

export interface UiKimiSwarmSession {
  readonly sessionId: SessionId;
  readonly agents: ComputedRef<Readonly<Record<string, KimiSubagentSnapshot>>>;
  readonly tasks: ComputedRef<readonly KimiTaskSummary[]>;
  readonly swarmMode: ComputedRef<SwarmModeState>;
  readonly swarmRuns: ComputedRef<Readonly<Record<string, SwarmRunSnapshot>>>;
  loadSubagentMessages(agentId: KimiSubagentId, options?: { readonly before?: number; readonly limit?: number }): Promise<ChatMessagesPage>;
  stopSubagent(agentId: KimiSubagentId, reason?: string): Promise<boolean>;
  detachForeground(target?: { readonly toolCallId?: ToolCallId; readonly agentId?: KimiSubagentId }): Promise<number>;
  stopTask(taskId: string, reason?: string): Promise<boolean>;
  sendSubagentMessage(agentId: KimiSubagentId, text: string): Promise<boolean>;
  setSwarmMode(active: boolean): Promise<SwarmModeState>;
  abortSwarm(toolCallId: ToolCallId): Promise<boolean>;
}

const DEFAULT_SWARM_MODE: SwarmModeState = { active: false, trigger: null, reminderDelivered: false };
export class UiKimiSwarmService {
  private readonly chatManager = inject(UiChatManagerService);
  private readonly sessionsService = inject(UiSessionManagerService);
  private readonly tabs = inject(UiTabsService);
  private readonly bottomPanel = optionalInject(UiPanelService);
  private readonly statusBar = optionalInject(UiStatusBarService);
  private readonly notifications = optionalInject(UiNotificationService);
  private readonly sessionMap = shallowReactive(new Map<SessionId, UiKimiSwarmSession>());

  readonly currentSession: ComputedRef<UiKimiSwarmSession | undefined> = computed(() => {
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

  forSession(sessionId: SessionId): UiKimiSwarmSession | undefined {
    const existing = this.sessionMap.get(sessionId);
    if (existing) return existing;
    if (this.sessionsService.sessions.value.some((s) => s.id === sessionId)) {
      this.chatManager.scope(sessionId);
      return this.sessionMap.get(sessionId);
    }
    return undefined;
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

  private mountSession(chat: { readonly sessionId: SessionId }): void {
    const composer = inject(UiComposerService);
    const slashCommands = inject(UiSlashCommandsService);
    const stateSync = inject(StateSyncClientService);
    const rpc = inject(RpcClientService);

    const subagentSync = stateSync.use(KimiSubagentStateSyncContract);
    const swarmSync = stateSync.use(KimiSwarmStateSyncContract);

    const subagentRpc = rpc.use(KimiSubagentRpcContract);
    const swarmRpc = rpc.use(KimiSwarmRpcContract);

    const session: UiKimiSwarmSession = {
      sessionId: chat.sessionId,
      agents: computed(() => subagentSync.agents.value ?? {}),
      tasks: computed(() => subagentSync.tasks.value ?? []),
      swarmMode: computed(() => swarmSync.mode.value ?? DEFAULT_SWARM_MODE),
      swarmRuns: computed(() => swarmSync.runs.value ?? {}),
      loadSubagentMessages: (agentId, opts) =>
        subagentRpc.loadMessages({ agentId, before: opts?.before, limit: opts?.limit }),
      stopSubagent: (agentId, reason) => subagentRpc.stop({ agentId, reason }),
      detachForeground: (target) => subagentRpc.detach(target ?? {}),
      stopTask: (taskId, reason) => subagentRpc.stopTask({ taskId, reason }),
      sendSubagentMessage: (agentId, text) => subagentRpc.sendMessage({ agentId, text }),
      setSwarmMode: (active) => swarmRpc.setMode({ active, trigger: "command" }),
      abortSwarm: (toolCallId) => swarmRpc.abortSwarm({ toolCallId }),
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
        name: "tasks",
        description: "Open the background tasks panel",
        execute: () => {
          this.openTasksPanel();
          composer.draft.value = withDraftText(composer.draft.value, "");
        },
      },
      {
        name: "swarm",
        description: "Toggle Swarm mode or launch a swarm task",
        argumentHint: "[on|off|<task>]",
        execute: async (args) => {
          const trimmed = args?.trim() ?? "";
          const lower = trimmed.toLowerCase();
          composer.draft.value = withDraftText(composer.draft.value, "");
          if (trimmed.length === 0 || lower === "on" || lower === "off") {
            const nextActive =
              lower === "on" ? true : lower === "off" ? false : !session.swarmMode.value.active;
            await session.setSwarmMode(nextActive);
            this.notifications?.notify(nextActive ? "Swarm mode activated" : "Swarm mode deactivated");
            return;
          }
          await session.setSwarmMode(true);
          await composer.send([TextBlock.create({ text: trimmed })]);
        },
      },
    ]);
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

      const swarmActive = s.swarmMode.value.active;
      if (swarmActive) {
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
