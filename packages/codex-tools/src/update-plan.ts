// Copyright 2025 OpenAI. Portions adapted from OpenAI Codex under Apache License 2.0 (see ../LICENSE.codex and ../../NOTICE).

import { inject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { ToolCallService, functionTool } from "@harness/tool-call";
import { shallowRef } from "reactivity";
import { updatePlanParameters, type UpdatePlanArgs } from "./parameters.ts";

const UPDATE_PLAN_DESCRIPTION =
  "Updates the task plan.\nProvide an optional explanation and a list of plan items, each with a step and status.\nAt most one step can be in_progress at a time.\n";

export function useUpdatePlanTool(): void {
  const toolCall = inject(ToolCallService);
  const latestPlan = shallowRef<UpdatePlanArgs>();
  toolCall.useTool(functionTool({
    name: "update_plan",
    description: UPDATE_PLAN_DESCRIPTION,
    parameters: updatePlanParameters,
    execute(plan) {
      latestPlan.value = plan;
      return [TextBlock.create({ text: "Plan updated" })];
    },
  }));
}
