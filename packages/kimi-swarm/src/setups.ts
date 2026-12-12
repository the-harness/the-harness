import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { KimiSubagentService } from "@harness/kimi-subagent";
import {
  AssistantMessage,
  MessageMeta,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
} from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { StateSyncServerService } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { onScopeDispose, watch } from "reactivity";
import { KimiAgentSwarmToolDefinition } from "./agentSwarmTool.ts";
import { KimiSwarmRpcContract, KimiSwarmStateSyncContract } from "./contract.ts";
import { mixedAgentSwarmDeniedMessage, multipleAgentSwarmDeniedMessage } from "./prompts.ts";
import { KimiSwarmModeField, KimiSwarmService } from "./service.ts";
import { SwarmSlashCommand } from "./types.ts";

export const useKimiSwarmSlashCommand = defineSetup(() => {
  const swarm = inject(KimiSwarmService);
  const command = new SwarmSlashCommand();
  command.execute = (args?: string) => swarm.executeSlashCommand(args);
  inject(SlashCommandRegistry).hooks.collect.use((_, next) => [...next(), command]);
});

export const useKimiSwarmStateSync = defineSetup(() => {
  const swarm = inject(KimiSwarmService);
  optionalInject(StateSyncServerService)?.useHandlers(KimiSwarmStateSyncContract, {
    mode: () => swarm.modeHost,
    runs: () => swarm.runsHost,
  });
});

export const useKimiSwarmRpc = defineSetup(() => {
  const swarm = inject(KimiSwarmService);
  optionalInject(RpcServerService)?.useHandlers(KimiSwarmRpcContract, {
    setMode: (input) => (input.active ? swarm.enter(input.trigger ?? "command") : swarm.exit()),
    abortSwarm: (input) => swarm.abortSwarm(input.toolCallId),
  });
});

export const useKimiSwarmAgentHooks = defineSetup(() => {
  const swarm = inject(KimiSwarmService);
  const loop = inject(AgentLoop);
  const context = inject(Context);
  const toolCall = inject(ToolCallService);

  context.hooks.batch.use((messages, next) => {
    const batch = next(messages);
    batch.meta.set(KimiSwarmModeField, swarm.modeHost.value);
    return batch;
  });

  loop.hooks.batchMessages.use((_history, next) => {
    const reminder = swarm.consumeTurnReminder();
    if (reminder) {
      context.pending.messages.push(
        UserMessage.create({
          content: [TextBlock.create({ text: `<system-reminder>\n${reminder}\n</system-reminder>` })],
          meta: new MessageMeta().set(SupplementaryField, true),
        }),
      );
    }
    return next();
  });

  toolCall.hooks.execute.use(async (input, next) => {
    if (swarm.isActive.value) {
      const assistant = [...context.pending.messages]
        .reverse()
        .find(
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
    new KimiAgentSwarmToolDefinition(inject(KimiSwarmService), inject(KimiSubagentService)),
  );
});
