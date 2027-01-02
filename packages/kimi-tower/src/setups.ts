import { useAccessGuard } from "@harness/access";
import { CodexQuickJsRuntimeService } from "@harness/codex-quickjs-runtime";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject, useSetup } from "@harness/di";
import { ModelInput } from "@harness/model-input";
import { KimiSubagentService } from "@harness/kimi-subagent";
import { KimiSwarmService } from "@harness/kimi-swarm";
import { TextBlock, UserMessage } from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import {
  SessionControlCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { StateSyncServerService } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { effectScope, onScopeDispose, watchEffect, type EffectScope } from "reactivity";
import { KimiTowerRpcContract, KimiTowerStateSyncContract } from "./contract.ts";
import { checkMainTowerToolGuard, checkTowerWorkerToolGuard, towerGuardDenialResult } from "./guards.ts";
import { TOWER_WORKER_OVERLAY, TOWER_WORKER_PROFILE, TOWER_WORKER_TOOLS } from "./prompts.ts";
import { KimiTowerService } from "./service.ts";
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
    useSetup(() => {
      const toolCall = optionalInject(ToolCallService);
      const runtime = optionalInject(CodexQuickJsRuntimeService);
      const binding = tower.getWorkerBinding(ctx.agentId);
      if (toolCall && binding) {
        registerTowerWorkerTools(tower, toolCall, ctx.agentId, runtime);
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
    });
    next();
  });
});

export const useKimiTowerSlashCommand = defineSetup(() => {
  const tower = inject(KimiTowerService);
  const command = TowerSlashCommand.create({
    execute: (args) => tower.executeSlashCommand(args),
  });
  inject(SlashCommandRegistry).hooks.collect.use((_, next) => [...next(), command]);
});

export const useKimiTowerStateSync = defineSetup(() => {
  const tower = inject(KimiTowerService);
  useAccessGuard(KimiTowerStateSyncContract.endpoints.mode.readRoute, (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(StateSyncServerService).useHandlers(KimiTowerStateSyncContract, {
    mode: () => tower.modeHost,
  });
});

export const useKimiTowerRpc = defineSetup(() => {
  const tower = inject(KimiTowerService);
  const { endpoints } = KimiTowerRpcContract;
  useAccessGuard(endpoints.status.route, (a) => a.can(SessionReadCapability.create()));
  useAccessGuard([endpoints.setMode.route, endpoints.teardown.route], (a) =>
    a.can(SessionControlCapability.create()),
  );
  inject(RpcServerService).useHandlers(KimiTowerRpcContract, {
    setMode: (input) => (input.active ? tower.enter(input.base) : Promise.resolve(tower.exit())),
    status: () => tower.readStatus(),
    teardown: (input) => tower.teardown(input),
  });
});

export const useKimiTowerMainTools = defineSetup(() => {
  const tower = inject(KimiTowerService);
  const toolCall = inject(ToolCallService);
  const runtime = optionalInject(CodexQuickJsRuntimeService);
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
        registerTowerMainTools(tower, toolCall, runtime);
      });
    } else if (!active && toolScope) {
      toolScope.stop();
      toolScope = undefined;
    }
  });
});

export const useKimiTowerPrepareMessagesHook = defineSetup(() => {
  const tower = inject(KimiTowerService);
  const context = inject(Context);
  // Builds that do not commit (side questions) leave the head in place; count one turn per head.
  let countedHead: unknown;
  inject(ModelInput).hooks.build.use((_history, next) => {
    if (countedHead !== undefined && countedHead === context.head) return next();
    countedHead = context.head;
    const reminderText = tower.consumeTurnReminder();
    if (reminderText) {
      context.pending.push(
        UserMessage.create({
          content: [TextBlock.create({ text: `<system-reminder>\n${reminderText}\n</system-reminder>` })],
          triggersStep: false,
        }),
      );
    }
    return next();
  });
});

export const useKimiTowerToolExecuteHook = defineSetup(() => {
  const tower = inject(KimiTowerService);
  const toolCall = inject(ToolCallService);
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
