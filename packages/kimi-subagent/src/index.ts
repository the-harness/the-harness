import { SupplementaryField } from "@harness/agent-loop";
import { createDescriptor, inject, optionalInject, useServices } from "@harness/di";
import { KimiExternalHooksService } from "@harness/kimi-external-hooks";
import { KimiPluginRegistry } from "@harness/kimi-plugins";
import { KimiTaskRegistry } from "@harness/kimi-tools";
import { MessageMeta, UserMessage } from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import { SessionCatalog } from "@harness/session-catalog";
import { SessionManager } from "@harness/session-manager";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { StateSyncServerService } from "@harness/state-sync";
import { watchEffect } from "reactivity";
import { KimiSubagentRpcContract, KimiSubagentStateSyncContract } from "./contract.ts";
import { KimiSubagentService } from "./service.ts";
import type { KimiSubagentServiceOptions } from "./types.ts";

export * from "./types.ts";
export { KimiSubagentRpcContract, KimiSubagentStateSyncContract } from "./contract.ts";
export {
  AGENT_TOOLS,
  CODER_TOOLS,
  DEFAULT_PROFILE_NAME,
  EXPLORE_TOOLS,
  KimiAgentProfileRegistry,
  PLAN_TOOLS,
  buildProfileDescriptions,
  isToolAllowedForProfile,
  matchesProfileTool,
} from "./profiles.ts";
export {
  AGENT_BACKGROUND_DESCRIPTION,
  AGENT_BACKGROUND_DISABLED_DESCRIPTION,
  AGENT_DESCRIPTION_BASE,
  AGENT_FORK_DESCRIPTION,
  CODER_ROLE_OVERLAY,
  EXPLORE_ROLE_OVERLAY,
  FORK_CONTEXT_NOTICE,
  FORK_EXPERIMENTAL_UNAVAILABLE,
  FORK_WITH_MODEL_UNAVAILABLE,
  FORK_WITH_RESUME_UNAVAILABLE,
  FORK_WITH_TYPE_UNAVAILABLE,
  PLAN_ROLE_OVERLAY,
  SUBAGENT_BACKGROUND_TASK_NOTICE,
  TASK_AGENT_ROLE_PREFIX,
  stripParameterProperty,
} from "./prompts.ts";
export { collectGitContext } from "./gitContext.ts";
export {
  generateSubagentId,
  isRateLimitError,
  KimiSubagentService,
  resolveSubagentTimeoutMs,
  type KimiSubagentHooks,
  type KimiSubagentRunGuardInput,
  type KimiSubagentSetupContext,
} from "./service.ts";
export {
  BACKGROUND_AGENT_UNAVAILABLE,
  NO_PARTIAL_OUTPUT,
  PARTIAL_OUTPUT_NOTICE,
  RESUME_WITH_TYPE_UNAVAILABLE,
  SUBAGENT_STOPPED_MESSAGE,
  SubagentToolInputSchema,
  USER_INTERRUPTED_SUBAGENT_MESSAGE,
  useAgentTool,
  type SubagentToolInput,
} from "./agentTool.ts";

/** 在会话作用域注册 KimiSubagentService 与 RPC / StateSync 通道。 */
export function useKimiSubagentHandlers(options: KimiSubagentServiceOptions = {}): void {
  const sessionManager = inject(SessionManager);
  const catalog = optionalInject(SessionCatalog);
  sessionManager.useSessionSetup(({ id }) => {
    useServices([createDescriptor(KimiSubagentService, id, options)]);
    const subagents = inject(KimiSubagentService);
    const slashCommands = optionalInject(SlashCommandRegistry);
    if (slashCommands) {
      const tasksCommand = Object.assign(new BuiltinSlashCommand(), {
        name: "tasks",
        description: "View running and background tasks",
        execute: () =>
          UserMessage.create({
            content: [],
            meta: new MessageMeta().set(SupplementaryField, true),
          }),
      });
      slashCommands.hooks.collect.use((_, next) => {
        const isKimi = catalog?.get(id)?.presetId === "kimi-coding-agent";
        return isKimi ? [...next(), tasksCommand] : next();
      });
    }
    inject(StateSyncServerService).useHandlers(KimiSubagentStateSyncContract, {
      agents: () => subagents.agentsHost,
      tasks: () => subagents.tasksHost,
    });
    inject(RpcServerService).useHandlers(KimiSubagentRpcContract, {
      loadMessages: (input) =>
        subagents.loadMessages(input.agentId, { before: input.before, limit: input.limit }),
      stop: (input) => subagents.stop(input.agentId, input.reason),
      detach: (input) => subagents.detach(input),
      stopTask: async (input) => {
        const registry = sessionManager.get(id)?.getOptional(KimiTaskRegistry);
        const task = registry?.task(input.taskId);
        if (!task) return false;
        await task.stop(input.reason ?? "Stopped by user");
        return true;
      },
      sendMessage: (input) => subagents.sendMessage(input.agentId, input.text),
    });
  });
}

/** 在当前会话的 agent 作用域配置 KimiSubagentService 并挂载 Agent 工具。 */
export function useKimiSubagent(options: KimiSubagentServiceOptions = {}): KimiSubagentService {
  const service = inject(KimiSubagentService);
  service.configure(options);

  const registry = optionalInject(KimiPluginRegistry);
  if (registry !== undefined) {
    watchEffect(() => {
      for (const manifest of registry.plugins.value) {
        for (const agent of manifest.agents) {
          if (!service.profiles.get(agent.name)) {
            service.profiles.register({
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
  }

  const externalHooks = optionalInject(KimiExternalHooksService);
  if (externalHooks !== undefined) {
    service.hooks.setupSubagent.use(async (subCtx, next) => {
      await externalHooks.trigger("SubagentStart", {
        cwd: subCtx.cwd,
        matcherValue: subCtx.profile.name,
        inputData: { agentName: subCtx.profile.name },
      });
      await next(subCtx);
    });
  }

  return service;
}
