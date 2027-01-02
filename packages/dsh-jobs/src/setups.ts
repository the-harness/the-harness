import { defineSetup, inject } from "@harness/di";
import { ToolCallService } from "@harness/tool-call";
import { DshJobsService } from "./service.ts";
import { createJobKillTool, createJobListTool, createJobOutputTool } from "./tools.ts";

export const useJobOutputTool = defineSetup(() => {
  inject(ToolCallService).useTool(createJobOutputTool(inject(DshJobsService)));
});

export const useJobListTool = defineSetup(() => {
  inject(ToolCallService).useTool(createJobListTool(inject(DshJobsService)));
});

export const useJobKillTool = defineSetup(() => {
  inject(ToolCallService).useTool(createJobKillTool(inject(DshJobsService)));
});
