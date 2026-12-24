import { defineSetup, inject, optionalInject } from "@harness/di";
import { DshSubagentService } from "@harness/dsh-subagent";
import { DshSpillService } from "@harness/dsh-tools";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { ToolCallService } from "@harness/tool-call";
import { effectScope, onScopeDispose, watchEffect, type EffectScope } from "reactivity";
import { DshTeamService } from "./service.ts";
import {
  createTeamTaskCreateTool,
  createTeamTaskGetTool,
  createTeamTaskListTool,
  createTeamTaskUpdateTool,
} from "./tools.ts";

function whenTeamEnabled(team: DshTeamService, mount: () => void): void {
  let scope: EffectScope | undefined;
  onScopeDispose(() => {
    scope?.stop();
    scope = undefined;
  });
  watchEffect(() => {
    const active = team.isEnabled;
    if (active && !scope) {
      scope = effectScope();
      scope.run(mount);
    } else if (!active && scope) {
      scope.stop();
      scope = undefined;
    }
  });
}

export const useDshTeamSlashCommand = defineSetup(() => {
  const slashRegistry = optionalInject(SlashCommandRegistry);
  if (!slashRegistry) return;
  const team = inject(DshTeamService);
  const command = Object.assign(new BuiltinSlashCommand(), {
    name: "team",
    description: "Enable or disable Agent Teams shared task board (on|off)",
    argumentHint: "[on|off]",
    execute(args?: string) {
      const arg = (args ?? "").trim().toLowerCase();
      if (arg === "off") {
        team.setEnabled(false);
      } else if (arg === "on" || arg === "") {
        team.setEnabled(!team.isEnabled);
      }
    },
  });
  slashRegistry.hooks.collect.use((list, next) => [...next(list), command]);
});

export const useTeamTaskCreateTool = defineSetup(() => {
  const toolCall = inject(ToolCallService);
  const team = inject(DshTeamService);
  const spill = optionalInject(DshSpillService);
  whenTeamEnabled(team, () => {
    toolCall.useTool(createTeamTaskCreateTool(team, spill));
  });
});

export const useTeamTaskListTool = defineSetup(() => {
  const toolCall = inject(ToolCallService);
  const team = inject(DshTeamService);
  const spill = optionalInject(DshSpillService);
  whenTeamEnabled(team, () => {
    toolCall.useTool(createTeamTaskListTool(team, spill));
  });
});

export const useTeamTaskGetTool = defineSetup(() => {
  const toolCall = inject(ToolCallService);
  const team = inject(DshTeamService);
  const spill = optionalInject(DshSpillService);
  whenTeamEnabled(team, () => {
    toolCall.useTool(createTeamTaskGetTool(team, spill));
  });
});

export const useTeamTaskUpdateTool = defineSetup(() => {
  const toolCall = inject(ToolCallService);
  const team = inject(DshTeamService);
  const subagents = optionalInject(DshSubagentService);
  const spill = optionalInject(DshSpillService);
  whenTeamEnabled(team, () => {
    toolCall.useTool(createTeamTaskUpdateTool(team, subagents, spill));
  });
});
