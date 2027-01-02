import { useAccessGuard } from "@harness/access";
import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { ModelInput } from "@harness/model-input";
import { KimiSubagentService } from "@harness/kimi-subagent";
import {
  AssistantMessage,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
} from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import {
  SessionControlCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { StateSyncServerService } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { onScopeDispose, watch } from "reactivity";
import { KimiAgentSwarmToolDefinition } from "./agentSwarmTool.ts";
import { KimiSwarmRpcContract, KimiSwarmStateSyncContract } from "./contract.ts";
import { mixedAgentSwarmDeniedMessage, multipleAgentSwarmDeniedMessage } from "./prompts.ts";
import { KimiSwarmService } from "./service.ts";
import { SwarmSlashCommand } from "./types.ts";

export const useKimiSwarmSlashCommand = defineSetup(() => {
  const swarm = inject(KimiSwarmService);
  const command = SwarmSlashCommand.create({
    execute: (args) => swarm.executeSlashCommand(args),
  });
  inject(SlashCommandRegistry).hooks.collect.use((_, next) => [...next(), command]);
});

export const useKimiSwarmStateSync = defineSetup(() => {
  const swarm = inject(KimiSwarmService);
  useAccessGuard(
    [
      KimiSwarmStateSyncContract.endpoints.mode.readRoute,
      KimiSwarmStateSyncContract.endpoints.runs.readRoute,
    ],
    (a) => a.can(SessionReadCapability.create()),
  );
  inject(StateSyncServerService).useHandlers(KimiSwarmStateSyncContract, {
    mode: () => swarm.modeHost,
    runs: () => swarm.runsHost,
  });
});

export const useKimiSwarmRpc = defineSetup(() => {
  const swarm = inject(KimiSwarmService);
  useAccessGuard(
    [
      KimiSwarmRpcContract.endpoints.setMode.route,
      KimiSwarmRpcContract.endpoints.abortSwarm.route,
    ],
    (a) => a.can(SessionControlCapability.create()),
  );
  inject(RpcServerService).useHandlers(KimiSwarmRpcContract, {
    setMode: (input) => (input.active ? swarm.enter(input.trigger ?? "command") : swarm.exit()),
    abortSwarm: (input) => swarm.abortSwarm(input.toolCallId),
  });
});

export const useKimiSwarmPrepareMessagesHook = defineSetup(() => {
  const swarm = inject(KimiSwarmService);
  const context = inject(Context);
  inject(ModelInput).hooks.build.use((_history, next) => {
    const reminder = swarm.consumeTurnReminder();
    if (reminder) {
      context.pending.push(
        UserMessage.create({
          content: [TextBlock.create({ text: `<system-reminder>\n${reminder}\n</system-reminder>` })],
          triggersStep: false,
        }),
      );
    }
    return next();
  });
});

export const useKimiSwarmToolExecuteHook = defineSetup(() => {
  const swarm = inject(KimiSwarmService);
  const context = inject(Context);
  const toolCall = inject(ToolCallService);
  toolCall.hooks.execute.use(async (input, next) => {
    if (swarm.isActive.value) {
      const assistant = context.pending.find(
        (msg): msg is AssistantMessage =>
          msg instanceof AssistantMessage &&
          msg.content.some((b) => b instanceof ToolCallBlock && b.id === input.call.id),
      );
      if (assistant) {
        const calls = assistant.content.filter(
          (b): b is ToolCallBlock => b instanceof ToolCallBlock,
        );
        const swarmCount = calls.filter((c) => c.name === "AgentSwarm").length;
        if (swarmCount > 1 || (swarmCount === 1 && calls.length > 1)) {
          const denial =
            swarmCount > 1
              ? multipleAgentSwarmDeniedMessage(calls.length > swarmCount)
              : mixedAgentSwarmDeniedMessage();
          return ToolResultMessage.create({
            toolCallId: input.call.id,
            toolName: input.call.name,
            content: [TextBlock.create({ text: denial })],
            isError: true,
          });
        }
      }
    }
    return next();
  });
});

export const useKimiSwarmAutoExitWatch = defineSetup(() => {
  const swarm = inject(KimiSwarmService);
  const loop = inject(AgentLoop);
  let wasRunning = loop.isRunning.value;
  const stopWatch = watch(
    () => loop.isRunning.value,
    (running) => {
      if (wasRunning && !running) {
        const trigger = swarm.modeHost.value.trigger;
        if (trigger === "task" || trigger === "tool") {
          swarm.exit();
        }
      }
      wasRunning = running;
    },
    { flush: "sync" },
  );
  onScopeDispose(stopWatch);
});

export const useAgentSwarmTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    KimiAgentSwarmToolDefinition.create({
      swarm: inject(KimiSwarmService),
      subagents: inject(KimiSubagentService),
    }),
  );
});
