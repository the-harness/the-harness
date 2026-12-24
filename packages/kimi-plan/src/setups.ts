import { useAccessGuard } from "@harness/access";
import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { TextBlock, UserMessage } from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import {
  SessionControlCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { StateSyncServerService } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { SessionInteractionService } from "@harness/user-interaction";
import { KimiPlanRpcContract, KimiPlanStateSyncContract } from "./contract.ts";
import { KimiPlanService } from "./service.ts";
import { createExitPlanModeTool } from "./tools.ts";

const PLAN_BLOCKED_TOOLS = new Set(["TaskStop", "CronCreate", "CronDelete"]);

function extractWritePath(argsJson: string): string | undefined {
  try {
    const parsed = JSON.parse(argsJson) as Record<string, unknown>;
    if (typeof parsed["path"] === "string") return parsed["path"];
    if (typeof parsed["file_path"] === "string") return parsed["file_path"];
  } catch {
    return undefined;
  }
  return undefined;
}

export const useKimiPlanSlashCommand = defineSetup(() => {
  const slashRegistry = optionalInject(SlashCommandRegistry);
  if (!slashRegistry) return;
  const plan = inject(KimiPlanService);
  const command = Object.assign(new BuiltinSlashCommand(), {
    name: "plan",
    description: "Toggle, enable, disable, or clear plan mode",
    argumentHint: "[on|off|clear]",
    execute(args?: string) {
      plan.executeSlashCommand(args);
    },
  });
  slashRegistry.hooks.collect.use((list, next) => [...next(list), command]);
});

export const useKimiPlanStateSync = defineSetup(() => {
  const plan = inject(KimiPlanService);
  useAccessGuard(KimiPlanStateSyncContract.endpoints.active.readRoute, (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(StateSyncServerService).useHandlers(KimiPlanStateSyncContract, {
    active: () => plan.active,
  });
});

export const useKimiPlanRpc = defineSetup(() => {
  const plan = inject(KimiPlanService);
  useAccessGuard(KimiPlanRpcContract.endpoints.setActive.route, (a) =>
    a.can(SessionControlCapability.create()),
  );
  inject(RpcServerService).useHandlers(KimiPlanRpcContract, {
    setActive: ({ active }) => {
      if (active) plan.enter();
      else plan.exit();
      return plan.active.value;
    },
  });
});

export const useExitPlanModeTool = defineSetup(() => {
  const plan = inject(KimiPlanService);
  const interactions = optionalInject(SessionInteractionService);
  inject(ToolCallService).useTool(createExitPlanModeTool(plan, interactions));
});

export const useKimiPlanPrepareMessagesHook = defineSetup(() => {
  const plan = inject(KimiPlanService);
  const context = inject(Context);
  const loop = inject(AgentLoop);
  loop.hooks.prepareMessages.use((history, next) => {
    const reminder = plan.consumeReminder();
    if (reminder) {
      context.pending.push(
        UserMessage.create({
          content: [TextBlock.create({ text: `<system-reminder>\n${reminder}\n</system-reminder>` })],
          triggersStep: false,
        }),
      );
    }
    return next(history);
  });
});

export const useKimiPlanToolExecuteHook = defineSetup(() => {
  const plan = inject(KimiPlanService);
  const toolCall = optionalInject(ToolCallService);
  toolCall?.hooks.execute.use(async ({ call }, next) => {
    if (!plan.active.value) return next();
    if (call.name === "Write" || call.name === "Edit") {
      const target = extractWritePath(call.arguments);
      if (!target || !plan.isPlanFile(target)) {
        throw new Error(
          `Plan mode is active. You may only write or edit the plan file (${plan.planFilePath ?? "none"}). Call ExitPlanMode first to edit other files.`,
        );
      }
      return next();
    }
    if (PLAN_BLOCKED_TOOLS.has(call.name)) {
      throw new Error(
        `Tool "${call.name}" is not allowed while plan mode is active. Call ExitPlanMode first.`,
      );
    }
    return next();
  });
});
