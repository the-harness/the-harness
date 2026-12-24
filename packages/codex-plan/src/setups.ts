import { useAccessGuard } from "@harness/access";
import { ContextInjectionService } from "@harness/context-injection";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { DeveloperMessage, TextBlock } from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import {
  SessionControlCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { StateSyncServerService } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { CodexPlanRpcContract, CodexPlanStateSyncContract } from "./contract.ts";
import { CodexPlanService, renderCollaborationModeFragment } from "./service.ts";

export interface CodexPlanHookOptions {
  readonly defaultModeRequestUserInput?: boolean;
}

function createCollaborationModeMessage(text: string): DeveloperMessage {
  return DeveloperMessage.create({
    content: [TextBlock.create({ text })],
  });
}

export const useCodexPlanSlashCommand = defineSetup(() => {
  const slashRegistry = optionalInject(SlashCommandRegistry);
  if (!slashRegistry) return;
  const plan = inject(CodexPlanService);
  const command = Object.assign(new BuiltinSlashCommand(), {
    name: "plan",
    description: "Toggle or switch collaboration mode between default and plan",
    argumentHint: "[on|off]",
    execute(args?: string) {
      plan.executeSlashCommand(args);
    },
  });
  slashRegistry.hooks.collect.use((list, next) => [...next(list), command]);
});

export const useCodexPlanStateSync = defineSetup(() => {
  const plan = inject(CodexPlanService);
  useAccessGuard(CodexPlanStateSyncContract.endpoints.mode.readRoute, (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(StateSyncServerService).useHandlers(CodexPlanStateSyncContract, {
    mode: () => plan.mode,
  });
});

export const useCodexPlanRpc = defineSetup(() => {
  const plan = inject(CodexPlanService);
  useAccessGuard(CodexPlanRpcContract.endpoints.setMode.route, (a) =>
    a.can(SessionControlCapability.create()),
  );
  inject(RpcServerService).useHandlers(CodexPlanRpcContract, {
    setMode: ({ mode }) => {
      plan.setMode(mode);
      return plan.mode.value;
    },
  });
});

export const useCodexPlanCollaborationModeSource = defineSetup(() => {
  const plan = inject(CodexPlanService);
  optionalInject(ContextInjectionService)?.useSource(
    "codex:fragment:collaboration_mode",
    () =>
      plan.mode.value === "plan"
        ? createCollaborationModeMessage(renderCollaborationModeFragment("plan"))
        : undefined,
    {
      formatUpdate: () =>
        createCollaborationModeMessage(renderCollaborationModeFragment(plan.mode.value)),
      formatRemoval: () =>
        createCollaborationModeMessage(renderCollaborationModeFragment("default")),
    },
  );
});

export const useCodexPlanToolExecuteHook = defineSetup((options: CodexPlanHookOptions = {}) => {
  const plan = inject(CodexPlanService);
  optionalInject(ToolCallService)?.hooks.execute.use(async ({ call }, next) => {
    if (call.name === "update_plan" && plan.mode.value === "plan") {
      throw new Error("update_plan is a TODO/checklist tool and is not allowed in Plan mode");
    }
    if (
      call.name === "request_user_input" &&
      plan.mode.value !== "plan" &&
      options.defaultModeRequestUserInput !== true
    ) {
      throw new Error("request_user_input is only available in Plan mode");
    }
    return next();
  });
});
