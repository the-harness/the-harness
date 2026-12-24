import { useAccessGuard } from "@harness/access";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { DshSpillService } from "@harness/dsh-tools";
import { RpcServerService } from "@harness/rpc";
import {
  SessionControlCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { StateSyncServerService } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { SessionInteractionService } from "@harness/user-interaction";
import { effectScope, onScopeDispose, watchEffect, type EffectScope } from "reactivity";
import { DshPlanRpcContract, DshPlanStateSyncContract } from "./contract.ts";
import { DshPlanService } from "./service.ts";
import { createExitPlanModeTool } from "./tools.ts";

export const useDshPlanSlashCommand = defineSetup(() => {
  const slashRegistry = optionalInject(SlashCommandRegistry);
  if (!slashRegistry) return;
  const plan = inject(DshPlanService);
  const command = Object.assign(new BuiltinSlashCommand(), {
    name: "plan",
    description: "Enter or leave plan mode",
    argumentHint: "[off|message]",
    execute(args?: string) {
      const arg = (args ?? "").trim();
      if (arg.toLowerCase() === "off") {
        plan.setActive(false, { notify: true });
        return;
      }
      plan.setActive(true, { notify: true });
    },
  });
  slashRegistry.hooks.collect.use((list, next) => [...next(list), command]);
});

export const useDshPlanStateSync = defineSetup(() => {
  const plan = inject(DshPlanService);
  useAccessGuard(DshPlanStateSyncContract.endpoints.active.readRoute, (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(StateSyncServerService).useHandlers(DshPlanStateSyncContract, {
    active: () => plan.active,
  });
});

export const useDshPlanRpc = defineSetup(() => {
  const plan = inject(DshPlanService);
  useAccessGuard(DshPlanRpcContract.endpoints.setActive.route, (a) =>
    a.can(SessionControlCapability.create()),
  );
  inject(RpcServerService).useHandlers(DshPlanRpcContract, {
    setActive: ({ active }) => {
      plan.setActive(active, { notify: true });
      return plan.active.value;
    },
  });
});

export const useExitPlanModeTool = defineSetup(() => {
  const plan = inject(DshPlanService);
  const toolCall = inject(ToolCallService);
  const spill = optionalInject(DshSpillService);
  const interactions = optionalInject(SessionInteractionService);

  let toolScope: EffectScope | undefined;
  onScopeDispose(() => {
    toolScope?.stop();
    toolScope = undefined;
  });
  watchEffect(() => {
    if (plan.entered.value && !toolScope) {
      toolScope = effectScope();
      toolScope.run(() => {
        toolCall.useTool(createExitPlanModeTool(plan, spill, interactions));
      });
    }
  });
});
