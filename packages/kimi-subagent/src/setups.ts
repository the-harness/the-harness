import { useAccessGuard } from "@harness/access";
import { ContextInjectionService } from "@harness/context-injection";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { KimiExternalHooksService } from "@harness/kimi-external-hooks";
import { KimiPluginRegistry } from "@harness/kimi-plugins";
import { TextBlock, UserMessage } from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import {
  SessionControlCapability,
  SessionPromptCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { StateSyncServerService } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { effectScope, onScopeDispose, watchEffect, type EffectScope } from "reactivity";
import { KimiAgentToolDefinition } from "./agentTool.ts";
import { KimiSubagentRpcContract, KimiSubagentStateSyncContract } from "./contract.ts";
import { buildSubagentModelsReminder, SUBAGENT_BACKGROUND_TASK_NOTICE } from "./prompts.ts";
import { KimiSubagentService } from "./service.ts";
import type { KimiSubagentServiceOptions } from "./types.ts";

const MODELS_REMINDER_SECTION_ID = "kimi-subagent:models";
const SUBAGENT_NOTICE_SECTION_ID = "kimi-subagent:background-task-notice";

export const useKimiSubagentTasksCommand = defineSetup(() => {
  const slashCommands = optionalInject(SlashCommandRegistry);
  if (!slashCommands) return;
  const tasksCommand = Object.assign(new BuiltinSlashCommand(), {
    name: "tasks",
    description: "View running and background tasks",
    execute: () =>
      UserMessage.create({
        content: [],
        triggersStep: false,
      }),
  });
  slashCommands.hooks.collect.use((_, next) => [...next(), tasksCommand]);
});

export const useKimiSubagentStateSync = defineSetup(() => {
  const subagents = inject(KimiSubagentService);
  useAccessGuard(
    [
      KimiSubagentStateSyncContract.endpoints.agents.readRoute,
      KimiSubagentStateSyncContract.endpoints.tasks.readRoute,
    ],
    (a) => a.can(SessionReadCapability.create()),
  );
  inject(StateSyncServerService).useHandlers(KimiSubagentStateSyncContract, {
    agents: () => subagents.agentsHost,
    tasks: () => subagents.tasksHost,
  });
});

export const useKimiSubagentRpc = defineSetup(() => {
  const subagents = inject(KimiSubagentService);
  const { endpoints } = KimiSubagentRpcContract;
  useAccessGuard(endpoints.loadMessages.route, (a) => a.can(SessionReadCapability.create()));
  useAccessGuard(endpoints.sendMessage.route, (a) => a.can(SessionPromptCapability.create()));
  useAccessGuard([endpoints.stop.route, endpoints.detach.route, endpoints.stopTask.route], (a) =>
    a.can(SessionControlCapability.create()),
  );
  inject(RpcServerService).useHandlers(KimiSubagentRpcContract, {
    loadMessages: (input) =>
      subagents.loadMessages(input.agentId, { before: input.before, limit: input.limit }),
    stop: (input) => subagents.stop(input.agentId, input.reason),
    detach: (input) => subagents.detach(input),
    stopTask: (input) => subagents.stopTask(input.taskId, input.reason),
    sendMessage: (input) => subagents.sendMessage(input.agentId, input.text),
  });
});

export const useKimiSubagentConfig = defineSetup((options: KimiSubagentServiceOptions = {}) => {
  inject(KimiSubagentService).configure(options);
});

export const useKimiSubagentPluginProfiles = defineSetup(() => {
  const registry = optionalInject(KimiPluginRegistry);
  if (registry === undefined) return;
  const subagents = inject(KimiSubagentService);
  let inner: EffectScope | undefined;
  watchEffect(() => {
    inner?.stop();
    inner = effectScope();
    inner.run(() => {
      for (const manifest of registry.plugins.value) {
        for (const agent of manifest.agents) {
          if (!subagents.profiles.get(agent.name)) {
            subagents.profiles.useProfile({
              name: agent.name,
              description: agent.description,
              whenToUse: agent.whenToUse,
              tools: agent.tools,
              disallowedTools: agent.disallowedTools,
              roleInstructions: agent.roleInstructions,
            });
          }
        }
      }
    });
  });
  onScopeDispose(() => inner?.stop());
});

export const useKimiSubagentExternalHooks = defineSetup(() => {
  const externalHooks = optionalInject(KimiExternalHooksService);
  if (externalHooks === undefined) return;
  inject(KimiSubagentService).hooks.onStart.use(async (subCtx, next) => {
    await externalHooks.trigger("SubagentStart", {
      cwd: subCtx.cwd,
      matcherValue: subCtx.profile.name,
      inputData: { agentName: subCtx.profile.name },
    });
    await next(subCtx);
  });
});

export const useKimiSubagentModelsReminder = defineSetup(() => {
  const subagents = optionalInject(KimiSubagentService);
  const injection = optionalInject(ContextInjectionService);
  const toolCall = optionalInject(ToolCallService);
  if (!subagents || !injection || !toolCall) return;

  injection.useSource(MODELS_REMINDER_SECTION_ID, () => {
    if (!subagents.exposesModelChoice) return undefined;
    const hasDelegationTool = toolCall.tools.some(
      (t) =>
        t.name === "Agent" ||
        t.name === "AgentSwarm" ||
        t.name === "TowerSpawn" ||
        t.name === "TowerExec",
    );
    if (!hasDelegationTool) return undefined;
    const text = buildSubagentModelsReminder(subagents.secondaryModels);
    return UserMessage.create({
      content: [TextBlock.create({ text })],
      triggersStep: false,
    });
  });
});

export const useKimiSubagentBackgroundTaskNotice = defineSetup(() => {
  const injection = optionalInject(ContextInjectionService);
  const toolCall = optionalInject(ToolCallService);
  if (!injection || !toolCall) return;
  if (!toolCall.tools.some((t) => t.name === "WaitFor")) return;
  injection.useSource(SUBAGENT_NOTICE_SECTION_ID, () =>
    UserMessage.create({
      content: [
        TextBlock.create({
          text: `<system-reminder>\n${SUBAGENT_BACKGROUND_TASK_NOTICE}\n</system-reminder>`,
        }),
      ],
      triggersStep: false,
    }),
  );
});

export const useAgentTool = defineSetup(() => {
  const subagents = inject(KimiSubagentService);
  const toolCall = inject(ToolCallService);
  toolCall.useTool(new KimiAgentToolDefinition(subagents, toolCall));
});
