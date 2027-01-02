import { defineSetup, inject } from "@harness/di";
import { ModelSelectionService } from "@harness/model-selection";
import { ToolCallService } from "@harness/tool-call";
import { WebSearchService } from "@harness/web-search";
import type { CodexToolsOptions } from "./index.ts";
import { createRequestUserInputTool } from "./request-user-input.ts";
import { createUpdatePlanTool } from "./update-plan.ts";
import { createWebSearchTool } from "./web-search.ts";
import { CodexWorkspaceTools } from "./workspace.ts";

export const useExecCommandTool = defineSetup(() => {
  inject(ToolCallService).useTool(inject(CodexWorkspaceTools).execCommand);
});

export const useWriteStdinTool = defineSetup(() => {
  inject(ToolCallService).useTool(inject(CodexWorkspaceTools).writeStdin);
});

export const useApplyPatchTool = defineSetup(() => {
  inject(ToolCallService).useTool(inject(CodexWorkspaceTools).applyPatch);
});

export const useViewImageTool = defineSetup((options: CodexToolsOptions = {}) => {
  if (options.viewImage === false) return;
  inject(ToolCallService).useTool(inject(CodexWorkspaceTools).viewImage);
});

export const useWebSearchTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createWebSearchTool(inject(WebSearchService), inject(ModelSelectionService)),
  );
});

export const useUpdatePlanTool = defineSetup(() => {
  inject(ToolCallService).useTool(createUpdatePlanTool());
});

export const useRequestUserInputTool = defineSetup(() => {
  inject(ToolCallService).useTool(createRequestUserInputTool());
});
