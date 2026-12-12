import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { KimiSubagentService } from "@harness/kimi-subagent";
import { KimiSwarmService } from "@harness/kimi-swarm";
import { MessageMeta, TextBlock, UserMessage } from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { StateSyncServerService } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { effectScope, onScopeDispose, watchEffect, type EffectScope } from "reactivity";
import { KimiTowerRpcContract, KimiTowerStateSyncContract } from "./contract.ts";
import { checkMainTowerToolGuard, checkTowerWorkerToolGuard, towerGuardDenialResult } from "./guards.ts";
import { TOWER_WORKER_OVERLAY, TOWER_WORKER_PROFILE, TOWER_WORKER_TOOLS } from "./prompts.ts";
import { KimiTowerModeField, KimiTowerService } from "./service.ts";
import { registerTowerMainTools, registerTowerWorkerTools } from "./tools.ts";
import { TowerSlashCommand } from "./types.ts";

export const useKimiTowerWorkerProfile = defineSetup(() => {
  inject(KimiSubagentService).profiles.useProfile({
    name: TOWER_WORKER_PROFILE,
    description:
      "Tower worker/reviewer agent — executes one tower mission in its own git worktree (or reviews one branch), coordinating only through Tower* tools. Spawned via the TowerSpawn tool.",
    whenToUse:
      "Use this agent for non-trivial software engineering work that may require reading files, editing code, running commands, and returning a compact but technically complete summary to the parent agent.",
    tools: TOWER_WORKER_TOOLS,
    roleInstructions: TOWER_WORKER_OVERLAY,
  });
});

export const useKimiTowerSwarmMutualExclusion = defineSetup(() => {
  const tower = inject(KimiTowerService);
  const swarm = inject(KimiSwarmService);
  onScopeDispose(
    swarm.onEnter(() => {
      if (tower.isActive.value) tower.exit();
    }),
  );
});

export const useKimiTowerBeforeSubagentRunHook = defineSetup(() => {
  const tower = inject(KimiTowerService);
  inject(KimiSubagentService).hooks.beforeRun.use((input, next) => {
    if (tower.isActive.value && input.kind === "resume" && input.agentId) {
      const binding = tower.getWorkerBinding(input.agentId);
      if (binding && !input.runInBackground) {
        return `Cannot foreground-resume tower roster agent "${binding.name}" while tower mode is active; pass run_in_background=true.`;
      }
    }
    return next();
  });
});

export const useKimiTowerSetupSubagentHook = defineSetup(() => {
  const tower = inject(KimiTowerService);
  inject(KimiSubagentService).hooks.setupSubagent.use((ctx, next) => {
    const toolCall = ctx.scope.getOptional(ToolCallService);
    const binding = tower.getWorkerBinding(ctx.agentId);
    if (toolCall && binding) {
      registerTowerWorkerTools(tower, toolCall, ctx.agentId);
      toolCall.hooks.execute.use(async (input, nextExec) => {
        const repoRoot = await tower.getRepoRoot();
        const denial = checkTowerWorkerToolGuard({
          call: input.call,
          repoRoot,
          assignedWorktree: binding.worktree,
          kind: binding.kind,
        });
        if (denial !== undefined) {
          return towerGuardDenialResult(input.call, denial);
        }
        return nextExec();
      });
    }
    next();
  });
});

export const useKimiTowerSlashCommand = defineSetup(() => {
  const tower = inject(KimiTowerService);
  const command = new TowerSlashCommand();
  command.execute = (args?: string) => tower.executeSlashCommand(args);
  inject(SlashCommandRegistry).hooks.collect.use((_, next) => [...next(), command]);
});

export const useKimiTowerStateSync = defineSetup(() => {
  const tower = inject(KimiTowerService);
  optionalInject(StateSyncServerService)?.useHandlers(KimiTowerStateSyncContract, {
    mode: () => tower.modeHost,
  });
});

export const useKimiTowerRpc = defineSetup(() => {
  const tower = inject(KimiTowerService);
  optionalInject(RpcServerService)?.useHandlers(KimiTowerRpcContract, {
    setMode: (input) => (input.active ? tower.enter(input.base) : Promise.resolve(tower.exit())),
    status: () => tower.readStatus(),
    teardown: (input) => tower.teardown(input),
  });
});

export const useKimiTowerAgentHooks = defineSetup(() => {
  const tower = inject(KimiTowerService);
  const loop = inject(AgentLoop);
  const context = inject(Context);
  const toolCall = inject(ToolCallService);

  let toolScope: EffectScope | undefined;
  onScopeDispose(() => {
    toolScope?.stop();
    toolScope = undefined;
  });
  watchEffect(() => {
    const active = tower.modeHost.value.active;
    if (active && !toolScope) {
      toolScope = effectScope();
      toolScope.run(() => {
        registerTowerMainTools(tower, toolCall);
      });
    } else if (!active && toolScope) {
      toolScope.stop();
      toolScope = undefined;
    }
  });

  context.hooks.batch.use((messages, next) => {
    const batch = next(messages);
    batch.meta.set(KimiTowerModeField, { active: tower.isActive.value });
    return batch;
  });

  loop.hooks.batchMessages.use((_history, next) => {
    const reminderText = tower.consumeTurnReminder();
    if (reminderText) {
      context.pending.messages.push(
        UserMessage.create({
          content: [TextBlock.create({ text: `<system-reminder>\n${reminderText}\n</system-reminder>` })],
          meta: new MessageMeta().set(SupplementaryField, true),
        }),
      );
    }
    return next();
  });

  toolCall.hooks.execute.use(async (input, next) => {
    if (tower.isActive.value) {
      const repoRoot = await tower.getRepoRoot();
      const denial = checkMainTowerToolGuard(input.call, repoRoot);
      if (denial !== undefined) {
        return towerGuardDenialResult(input.call, denial);
      }
    }
    return next();
  });
});
